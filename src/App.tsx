import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CopyButton, FileCard, useLocalState } from '@instinct/files';
import { ANSWERS, DISPLAY, acceptedReady, isAccepted } from './words';


const TZ = 'Africa/Cairo';
const MAX_GUESSES = 6;
const WORD_LENGTH = 5;

// ===== TEST MODE ==========================================================
// Replays are open and nothing is saved: no streak, no coins, no played-today
// marker. The real saved profile and progress are never written while this is
// true. Set it to false to put the once-a-day game back, with Fajr rollover
// and today's word untouched.
const TEST_MODE = false;
// ==========================================================================

// Arabic keyboard rows, laid out like the phone keyboard players already know.
// A key types the letter printed on it, hamza forms included; scoring folds every form
// to the letter the word list uses, so أ is checked as ا and never marked wrong.
const RAW_ROWS: string[][] = [
    ['ض', 'ص', 'ث', 'ق', 'ف', 'غ', 'ع', 'ه', 'خ', 'ح', 'ج'],
    ['ش', 'س', 'ي', 'ب', 'ل', 'ا', 'ت', 'ن', 'م', 'ك', 'ط'],
    ['ذ', 'ء', 'ؤ', 'ر', 'ى', 'ة', 'و', 'ز', 'ظ', 'د'],
];
const FOLD: Record<string, string> = {
    'أ': 'ا',
    'إ': 'ا',
    'آ': 'ا',
    'ٱ': 'ا',
    'ة': 'ه',
    'ى': 'ي',
    'ئ': 'ي',
    'ؤ': 'و',
};
const TYPEABLE = new Set(RAW_ROWS.flat().map((label) => FOLD[label] ?? label));

type Mark = 'correct' | 'present' | 'absent';
type Status = 'playing' | 'won' | 'lost';

// The onboarding example is a real guess scored against a real answer, so the
// letters on the tiles and their colours can never disagree.
const DEMO_GUESS = 'تخمين';
const DEMO_ANSWER = 'تمثال';

const EX_RIGHT: Mark[] = ['correct', 'absent', 'absent', 'absent', 'absent'];
const EX_WRONG_SPOT: Mark[] = ['absent', 'absent', 'present', 'absent', 'absent'];
const EX_MISSING: Mark[] = ['absent', 'absent', 'absent', 'absent', 'absent'];

type Progress = { date: string; guesses: string[]; status: Status; hinted: boolean };
type DayRecord = { won: boolean; guesses: number };
type Profile = {
    streak: number;
    best: number;
    golden: number;
    coins: number;
    solved: number;
    played: number;
    lastWin: string;
    mute: boolean;
    freezes: number;
    title: string;
    double: boolean;
    // 1 once the starting balance moved from 120 to 40; keeps the change one-off.
    eco?: number;
    name: string;
    college: string;
    pid: string;
    history: Record<string, DayRecord>;
    // Device-only switches: haptics, and the look he picked for the board.
    vib?: boolean;
    theme?: 'night' | 'day';
    // A round that ended before the player picked a name waits here, off the
    // board, and goes up the moment the name is written.
    pending?: { day: string; streak: number; guesses: number; secs?: number | null };
};

const EMPTY_PROGRESS: Progress = { date: '', guesses: [], status: 'playing', hinted: false };
const START_PROFILE: Profile = {
    streak: 0,
    best: 0,
    name: '',
    college: '',
    pid: '',
    history: {},
    golden: 0,
    coins: 40,
    solved: 0,
    played: 0,
    lastWin: '',
    mute: false,
    freezes: 0,
    title: 'مبتدئ',
    double: false,
    eco: 1,
};

// ---------- level: XP earned from his own play, never bought ----------
const XP_PER_DAY = 10;
const XP_WIN = 25;
const XP_FIRST_TRY = 15;
const XP_STREAK_STEP = 5;
const XP_STREAK_CAP = 25;

// Thresholds: 50, 110, 180, 260, 350, 450, 560, 680, 810, then +10 more on each gap.
const LEVEL_AT: number[] = (() => {
    const out: number[] = [];
    let total = 0;
    let gap = 50;
    for (let i = 0; i < 80; i += 1) {
        total += gap;
        out.push(total);
        gap += 10;
    }
    return out;
})();

function xpOf(history: Record<string, DayRecord> | undefined): number {
    const days = Object.keys(history || {}).sort();
    const map = history || {};
    let xp = 0;
    let run = 0;
    let prev = '';
    days.forEach((day) => {
        const rec = map[day];
        xp += XP_PER_DAY;
        if (!rec || !rec.won) {
            run = 0;
            prev = day;
            return;
        }
        run = prev && skippedDays(prev, day) === 1 ? run + 1 : 1;
        xp += XP_WIN;
        if (rec.guesses === 1) xp += XP_FIRST_TRY;
        xp += Math.min(XP_STREAK_CAP, XP_STREAK_STEP * run);
        prev = day;
    });
    return xp;
}

function levelOfXp(xp: number): number {
    let level = 1;
    LEVEL_AT.forEach((at) => {
        if (xp >= at) level += 1;
    });
    return level;
}

// ---------- the streak as a fire score ----------
// Heat runs 0..1 across the bands, so one flame visibly heats up with the streak.
const FIRE_STOPS = [
    { at: 0, h: 30, s: 62, l: 48 },
    { at: 1, h: 30, s: 70, l: 62 },
    { at: 3, h: 30, s: 78, l: 70 },
    { at: 6, h: 30, s: 85, l: 78 },
    { at: 10, h: 32, s: 92, l: 88 },
];

function fireColor(streak: number): string {
    const n = Math.max(0, streak);
    if (n >= 10) {
        const top = FIRE_STOPS[4];
        return `hsl(${top.h} ${top.s}% ${top.l}%)`;
    }
    for (let i = 0; i < FIRE_STOPS.length - 1; i += 1) {
        const a = FIRE_STOPS[i];
        const b = FIRE_STOPS[i + 1];
        if (n >= a.at && n <= b.at) {
            const t = b.at === a.at ? 0 : (n - a.at) / (b.at - a.at);
            const hue = b.h < a.h ? a.h + (b.h - 360 - a.h) * t : a.h + (b.h - a.h) * t;
            const sat = a.s + (b.s - a.s) * t;
            const lig = a.l + (b.l - a.l) * t;
            return `hsl(${((hue % 360) + 360) % 360} ${sat}% ${lig}%)`;
        }
    }
    return 'hsl(30 70% 62%)';
}

function fireTitle(streak: number): string {
    if (streak >= 10) return 'أسطوري';
    if (streak >= 6) return 'جامد أوي';
    if (streak >= 3) return 'جامد';
    return '';
}

// The flame grows in real steps: taller at each band, and the shape itself changes.
function flameStep(streak: number) {
    if (streak >= 10) return { shape: 'tall' as const, px: 40 };
    if (streak >= 6) return { shape: 'double' as const, px: 30 };
    if (streak >= 3) return { shape: 'double' as const, px: 22 };
    if (streak >= 1) return { shape: 'single' as const, px: 16 };
    return { shape: 'off' as const, px: 14 };
}

const FLAME_BOX: Record<string, [number, number]> = {
    single: [16, 22],
    double: [30, 22],
    tall: [22, 40],
    off: [16, 22],
};

const FLAME_PATH: Record<string, string> = {
    single: 'M8 1C9.6 6 13.6 8.6 13.6 14.2 13.6 18.6 11.2 21 8 21 4.8 21 2.4 18.6 2.4 14.2 2.4 8.6 6.4 6 8 1Z',
    off: 'M8 1C9.6 6 13.6 8.6 13.6 14.2 13.6 18.6 11.2 21 8 21 4.8 21 2.4 18.6 2.4 14.2 2.4 8.6 6.4 6 8 1Z',
    double:
        'M11 1C13 6.4 19.6 9.2 19.6 14.6 19.6 18.8 16.4 21 11 21 5.6 21 2.4 18.8 2.4 14.6 2.4 9.2 9 6.4 11 1Z M24.6 5.6C25.9 9 29.4 10.8 29.4 15 29.4 18.6 27.2 21 24.6 21 22 21 19.8 18.6 19.8 15 19.8 10.8 23.3 9 24.6 5.6Z',
    tall:
        'M11 1C14.4 10 20 14.2 20 24.2 20 33 16.2 39 11 39 5.8 39 2 33 2 24.2 2 14.2 7.6 10 11 1Z',
};

const FLAME_CORE: Record<string, string> = {
    single: 'M8 10.4C9.2 13.4 10.6 14.8 10.6 17 10.6 19.2 9.4 20.4 8 20.4 6.6 20.4 5.4 19.2 5.4 17 5.4 14.8 6.8 13.4 8 10.4Z',
    off: 'M8 10.4C9.2 13.4 10.6 14.8 10.6 17 10.6 19.2 9.4 20.4 8 20.4 6.6 20.4 5.4 19.2 5.4 17 5.4 14.8 6.8 13.4 8 10.4Z',
    double:
        'M11 11C12.8 14.6 15.4 16.4 15.4 18.6 15.4 20.4 13.6 21 11 21 8.4 21 6.6 20.4 6.6 18.6 6.6 16.4 9.2 14.6 11 11Z M24.6 12.6C25.6 15 27.4 16.2 27.4 17.8 27.4 19.4 26.2 20.2 24.6 20.2 23 20.2 21.8 19.4 21.8 17.8 21.8 16.2 23.6 15 24.6 12.6Z',
    tall:
        'M11 14C13.2 19.6 15.6 22.4 15.6 27.4 15.6 32.4 13.6 35.6 11 35.6 8.4 35.6 6.4 32.4 6.4 27.4 6.4 22.4 8.8 19.6 11 14Z',
};

function FireScore({
    streak,
    showTitle = false,
    scale = 1,
    numPx,
}: {
    streak: number;
    showTitle?: boolean;
    scale?: number;
    numPx?: number;
}) {
    const n = Math.max(0, streak);
    const step = flameStep(n);
    const color = n === 0 ? 'rgba(245,218,191,0.38)' : fireColor(n);
    const title = fireTitle(n);
    const height = Math.max(8, Math.round(step.px * scale));
    const [bw, bh] = FLAME_BOX[step.shape];
    const width = Math.round((height * bw) / bh);
    const glow =
        step.shape === 'tall'
            ? `drop-shadow(0 0 5px ${color}) drop-shadow(0 0 12px ${color})`
            : n > 0
              ? `drop-shadow(0 0 3px ${color})`
              : 'none';
    return (
        <span className="wg-fire" style={{ color }}>
            <svg
                width={width}
                height={height}
                viewBox={`0 0 ${bw} ${bh}`}
                aria-hidden="true"
                style={{ filter: glow, overflow: 'visible' }}
            >
                <path d={FLAME_PATH[step.shape]} fill="currentColor" />
                <path d={FLAME_CORE[step.shape]} fill="#0F3D3A" opacity={n >= 10 ? 0.22 : 0.34} />
            </svg>
            <b style={{ fontSize: `${numPx ?? Math.max(10, Math.round(height * 0.6))}px` }}>{n}</b>
            {showTitle && title ? <em style={{ fontSize: `${Math.max(9, Math.round(height * 0.26))}px` }}>{title}</em> : null}
        </span>
    );
}

// Small yellow circle with the level number, next to a player's name.
function LevelBadge({ level }: { level: number }) {
    return <span className="wg-lvl">{Math.max(1, level)}</span>;
}

// The share text always ends with the game link.
const SHARE_LINK = 'https://mohamed43-bee.github.io/khamneny/';

// Global leaderboard storage. Leave both empty to keep the board on this device only.
// Supabase project: Project URL and the public anon key (Settings -> API).
const SCORES_API = {
    url: 'https://uahsbtuntnjikokdfjvu.supabase.co',
    key: 'sb_publishable_13oZX2Ryh9z_0-t4aoU1vQ_5y7yt9QH',
};

type ScoreRow = { id: string; name: string; streak: number; guesses: number; day: string; level?: number; college?: string | null };

// The level and college columns are added by SQL on his side; until they exist
// the board falls back to rows without them instead of failing.
const scoreCols = { level: true, college: true };

function makeId(): string {
    try {
        const c = globalThis.crypto as Crypto | undefined;
        if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    } catch {
        /* older browsers */
    }
    return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function scoresUrl(day: string): string {
    const cols = ['id', 'name', 'streak', 'guesses', 'day'];
    if (scoreCols.level) cols.push('level');
    if (scoreCols.college) cols.push('college');
    // Only today's rows: the board ranks everyone on the same day's word.
    return `${SCORES_API.url}/rest/v1/scores?select=${cols.join(',')}&day=eq.${day}&order=created_at.desc&limit=500`;
}

// A player who never picked a name has no place on the board: no row, no rank.
function hasName(name: string | null | undefined): boolean {
    const clean = (name || '').trim();
    return clean.length > 0 && clean !== 'لاعب';
}

// The hall of fame lists players who set a name. A row that never got one
// (the default «لاعب») stays off the board entirely, with no rank.
function newestPerPlayer(rows: ScoreRow[]): ScoreRow[] {
    const seen = new Set<string>();
    const named = rows.filter((row) => hasName(row.name));
    const newest = named.filter((row) => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
    });
    newest.sort((a, b) => b.streak - a.streak || a.guesses - b.guesses);
    return newest.slice(0, 20);
}

// Every row of the day, before the board trims itself to the top twenty.
async function fetchScoreRows(day: string): Promise<ScoreRow[]> {
    if (!SCORES_API.url || !SCORES_API.key) return [];
    const headers = { apikey: SCORES_API.key, Authorization: `Bearer ${SCORES_API.key}` };
    let res = await fetchWithTimeout(scoresUrl(day), { headers }, 6000);
    while (!res.ok && (scoreCols.level || scoreCols.college)) {
        if (scoreCols.college) scoreCols.college = false;
        else scoreCols.level = false;
        res = await fetchWithTimeout(scoresUrl(day), { headers }, 6000);
    }
    if (!res.ok) throw new Error(`read ${res.status}`);
    return (await res.json()) as ScoreRow[];
}

async function fetchScores(day: string): Promise<ScoreRow[]> {
    return newestPerPlayer(await fetchScoreRows(day));
}

// The name reaches the board as soon as it changes, not only with the next score.
async function pushName(device: string, name: string): Promise<void> {
    if (!SCORES_API.url || !SCORES_API.key) return;
    try {
        await fetchWithTimeout(`${SCORES_API.url}/rest/v1/rpc/set_player_name`, {
            method: 'POST',
            headers: {
                apikey: SCORES_API.key,
                Authorization: `Bearer ${SCORES_API.key}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ p_device: device, p_name: name }),
        });
    } catch {
        /* the name still saves on the device */
    }
}

// The college rides on the same row as the name, so the board can show it.
async function pushCollege(device: string, college: string): Promise<void> {
    if (!SCORES_API.url || !SCORES_API.key) return;
    try {
        await fetchWithTimeout(`${SCORES_API.url}/rest/v1/rpc/set_player_college`, {
            method: 'POST',
            headers: {
                apikey: SCORES_API.key,
                Authorization: `Bearer ${SCORES_API.key}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ p_id: device, p_college: college }),
        });
    } catch {
        /* the college still saves on the device */
    }
}

// The daily counter stays hidden until this is flipped to true.
const PUBLIC_STATS = false;

type DayCounter = { entered: number; solved: number };

// A slow or silent server must never lock the game: every call gives up after a few seconds.
async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 4000): Promise<Response> {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), ms);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(id);
    }
}

async function loadDayCounter(day: string): Promise<DayCounter | null> {
    if (!SCORES_API.url || !SCORES_API.key) return null;
    const res = await fetchWithTimeout(`${SCORES_API.url}/rest/v1/days?day=eq.${day}&select=entered,solved`, {
        headers: { apikey: SCORES_API.key, Authorization: `Bearer ${SCORES_API.key}` },
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as DayCounter[];
    return rows[0] ?? { entered: 0, solved: 0 };
}

// 'word' means the server answered with today's word, 'missing' means the day has
// no row at all, and 'error' means we do not know what today's word is. The game
// only falls back to the built-in list on 'missing'.
type WordLookup = { state: 'word'; word: string } | { state: 'missing' } | { state: 'error' };

async function loadDayOverride(day: string): Promise<WordLookup> {
    if (!SCORES_API.url || !SCORES_API.key) return { state: 'missing' };
    try {
        const res = await fetchWithTimeout(`${SCORES_API.url}/rest/v1/words?day=eq.${day}&select=word`, {
            headers: { apikey: SCORES_API.key, Authorization: `Bearer ${SCORES_API.key}` },
        });
        if (!res.ok) return { state: 'error' };
        const rows = (await res.json()) as { word: string }[];
        const word = (rows[0]?.word ?? '').trim();
        return word ? { state: 'word', word } : { state: 'missing' };
    } catch {
        return { state: 'error' };
    }
}

// A day with no word yet is filled by the database: it picks one, stores it, and
// returns the same word to everyone who asks that day.
async function pickDayWord(day: string): Promise<WordLookup> {
    if (!SCORES_API.url || !SCORES_API.key) return { state: 'missing' };
    try {
        const res = await fetchWithTimeout(`${SCORES_API.url}/rest/v1/rpc/pick_day_word`, {
            method: 'POST',
            headers: rpcHeaders(),
            body: JSON.stringify({ p_day: day }),
        });
        if (!res.ok) return { state: 'missing' };
        const raw = (await res.json()) as string | null;
        const word = (raw || '').trim();
        return word ? { state: 'word', word } : { state: 'missing' };
    } catch {
        return { state: 'missing' };
    }
}

// One entry per device per day: the database decides whether to count it.
async function postEntry(day: string, device: string, won: boolean): Promise<void> {
    if (!SCORES_API.url || !SCORES_API.key) return;
    const headers = { apikey: SCORES_API.key, Authorization: `Bearer ${SCORES_API.key}`, 'Content-Type': 'application/json' };
    const body = JSON.stringify({ p_day: day, p_device: device, p_won: won });
    // Only the checked function is called: it validates the day inside the database.
    await fetchWithTimeout(`${SCORES_API.url}/rest/v1/rpc/enter_day_checked`, { method: 'POST', headers, body }).catch(() => undefined);
}

// The admin code is checked inside the database function, never in this page.
async function adminSetWord(code: string, day: string, word: string): Promise<{ ok: boolean; message: string }> {
    if (!SCORES_API.url || !SCORES_API.key) return { ok: false, message: 'محتاج توصيل قاعدة البيانات الأول' };
    const res = await fetch(`${SCORES_API.url}/rest/v1/rpc/admin_set_word`, {
        method: 'POST',
        headers: { apikey: SCORES_API.key, Authorization: `Bearer ${SCORES_API.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_code: code, p_day: day, p_word: word }),
    });
    if (!res.ok) return { ok: false, message: 'الكود غلط أو العملية اترفضت' };
    const out = (await res.json()) as { ok?: boolean; message?: string } | null;
    if (out && out.ok) return { ok: true, message: 'تم' };
    // The function answers in English; the page only ever shows Arabic.
    const raw = (out && out.message ? out.message : '').trim();
    const message = /code/i.test(raw)
        ? 'الكود غلط'
        : /word|length|حرف/i.test(raw)
          ? 'الكلمة لازم خمسة حروف من غير تشكيل'
          : /day|date/i.test(raw)
            ? 'التاريخ مش مظبوط'
            : 'العملية اترفضت';
    return { ok: false, message };
}

type SaveResult = 'saved' | 'rejected' | 'failed';

// The database writes the row itself and works out streak and level from that
// player's own rows. There is no client-side insert any more: when the function
// refuses or the network drops, the score simply is not on the board and the
// player is told so.
async function pushScore(row: ScoreRow): Promise<SaveResult> {
    if (!SCORES_API.url || !SCORES_API.key) return 'failed';
    try {
        const rpc = await fetchWithTimeout(`${SCORES_API.url}/rest/v1/rpc/submit_score`, {
            method: 'POST',
            headers: {
                apikey: SCORES_API.key,
                Authorization: `Bearer ${SCORES_API.key}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ p_device: row.id, p_name: row.name, p_day: row.day, p_guesses: row.guesses }),
        });
        if (!rpc.ok) return 'failed';
        const out = (await rpc.json().catch(() => null)) as { ok?: boolean } | null;
        return out && out.ok ? 'saved' : 'rejected';
    } catch {
        return 'failed';
    }
}

// ---------- the board ----------
// The ranking happens in the database, so the phone never pulls a day's rows
// and sorts them: three small functions answer the three lists.

type AllTimeRow = { id: string; name: string; college: string | null; level: number | null; best_streak: number; guesses: number; now_streak?: number };
type TodayRow = {
    pos: number;
    id: string;
    name: string;
    college: string | null;
    level: number | null;
    streak: number;
    guesses: number;
    secs: number | null;
    is_me: boolean;
};
type CollegeRow = { college: string; players: number; points: number };

// The phone buzzes on a tap when he left the switch on. Nothing else uses it.
function vibrate(pattern: number | number[]): void {
    try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
    } catch {
        /* haptics blocked */
    }
}

function rpcHeaders(): Record<string, string> {
    return { apikey: SCORES_API.key, Authorization: `Bearer ${SCORES_API.key}`, 'Content-Type': 'application/json' };
}

async function callBoard<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    if (!SCORES_API.url || !SCORES_API.key) throw new Error('no db');
    const res = await fetchWithTimeout(
        `${SCORES_API.url}/rest/v1/rpc/${fn}`,
        { method: 'POST', headers: rpcHeaders(), body: JSON.stringify(args) },
        6000,
    );
    if (!res.ok) throw new Error(`read ${res.status}`);
    return (await res.json()) as T;
}

const loadAllTime = () => callBoard<AllTimeRow[]>('board_alltime', { p_limit: 10 });
const loadToday = (day: string, id: string) => callBoard<TodayRow[]>('board_today', { p_day: day, p_id: id || null, p_limit: 3 });
const loadColleges = (day: string) => callBoard<CollegeRow[]>('board_colleges', { p_day: day });
const loadNamedCount = (day: string) => callBoard<number>('board_today_named', { p_day: day });

// The solve time rides on the score row, so a tie on guesses is settled by speed.
async function pushScoreTime(id: string, day: string, secs: number): Promise<void> {
    if (!SCORES_API.url || !SCORES_API.key) return;
    await fetchWithTimeout(`${SCORES_API.url}/rest/v1/rpc/set_score_time`, {
        method: 'POST',
        headers: rpcHeaders(),
        body: JSON.stringify({ p_id: id, p_day: day, p_secs: secs }),
    }).catch(() => undefined);
}

// Until those functions are installed in the database, the day is ranked on the
// phone the old way so the board never goes blank.
function localBoard(rows: ScoreRow[], meId: string): { all: AllTimeRow[]; today: TodayRow[]; colleges: CollegeRow[] } {
    const seen = new Set<string>();
    const one: ScoreRow[] = [];
    rows.forEach((row) => {
        if (!hasName(row.name) || seen.has(row.id)) return;
        seen.add(row.id);
        one.push(row);
    });
    const all = newestPerPlayer(rows).map((row) => ({
        id: row.id,
        name: row.name,
        college: row.college ?? null,
        level: row.level ?? null,
        best_streak: row.streak,
        guesses: row.guesses,
        now_streak: row.streak,
    }));
    const today = one
        .slice()
        .sort((a, b) => a.guesses - b.guesses || a.streak - b.streak)
        .map((row, index) => ({
            pos: index + 1,
            id: row.id,
            name: row.name,
            college: row.college ?? null,
            level: row.level ?? null,
            streak: row.streak,
            guesses: row.guesses,
            secs: null,
            is_me: row.id === meId,
        }))
        .filter((row) => row.pos <= 3 || row.is_me);
    const map = new Map<string, CollegeRow>();
    one.forEach((row) => {
        const college = (row.college || '').trim();
        if (!college) return;
        const entry = map.get(college) || { college, players: 0, points: 0 };
        entry.players += 1;
        entry.points += Math.max(1, 7 - Math.min(row.guesses, 6));
        map.set(college, entry);
    });
    return {
        all,
        today,
        colleges: [...map.values()].sort((a, b) => b.points - a.points || b.players - a.players),
    };
}

// ---------- text handling ----------

const DIACRITICS = /[\u064B-\u065F\u0670\u0640]/g;

function normalise(input: string): string {
    return input
        .replace(DIACRITICS, '')
        .replace(/[\u0623\u0625\u0622\u0671]/g, 'ا')
        .replace(/\u0629/g, 'ه')
        .replace(/\u0649/g, 'ي')
        .replace(/\u0624/g, 'و')
        .replace(/\u0626/g, 'ي');
}

function hashOf(text: string): number {
    let h = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function scoreGuess(guess: string, answer: string): Mark[] {
    // Both sides are folded first: أ إ آ count as ا, ئ as ي, ة as ه, ى as ي.
    const typed = normalise(guess).split('');
    const target = normalise(answer).split('');
    const marks: Mark[] = new Array(WORD_LENGTH).fill('absent');
    const pool: (string | null)[] = target.slice();
    for (let i = 0; i < WORD_LENGTH; i += 1) {
        if (typed[i] === target[i]) {
            marks[i] = 'correct';
            pool[i] = null;
        }
    }
    for (let i = 0; i < WORD_LENGTH; i += 1) {
        if (marks[i] === 'correct') continue;
        const at = pool.indexOf(typed[i]);
        if (at >= 0) {
            marks[i] = 'present';
            pool[at] = null;
        }
    }
    return marks;
}

// ---------- Cairo calendar ----------

function cairoParts(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: TZ,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(date);
    const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '0';
    return {
        year: pick('year'),
        month: pick('month'),
        day: pick('day'),
        hour: Number(pick('hour')),
        minute: Number(pick('minute')),
        second: Number(pick('second')),
    };
}

function dayKey(date = new Date()): string {
    const p = cairoParts(date);
    return `${p.year}-${p.month}-${p.day}`;
}

function shiftDay(key: string, days: number): string {
    const [y, m, d] = key.split('-').map(Number);
    const moved = new Date(Date.UTC(y, m - 1, d + days));
    return `${moved.getUTCFullYear()}-${String(moved.getUTCMonth() + 1).padStart(2, '0')}-${String(
        moved.getUTCDate(),
    ).padStart(2, '0')}`;
}

// ---------- Cairo Fajr (Egyptian General Authority of Survey, 19.5°) ----------
// The daily word starts at Fajr, so the day boundary is computed here instead of
// using midnight. No network call: solar declination and the equation of time
// give Fajr for any date, and Intl resolves Egypt's DST.

const CAIRO_LAT = 30.0444;
const CAIRO_LNG = 31.2357;
const FAJR_ANGLE = 19.5;

const rad = (value: number) => (value * Math.PI) / 180;
const deg = (value: number) => (value * 180) / Math.PI;

function julianDay(year: number, month: number, day: number): number {
    let y = year;
    let m = month;
    if (m <= 2) {
        y -= 1;
        m += 12;
    }
    const a = Math.floor(y / 100);
    const b = 2 - a + Math.floor(a / 4);
    return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + b - 1524.5;
}

function sunAt(jd: number): { decl: number; eqt: number } {
    const t = (jd - 2451545.0) / 36525;
    const l0 = (280.46646 + t * (36000.76983 + 0.0003032 * t)) % 360;
    const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
    const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
    const c =
        Math.sin(rad(m)) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
        Math.sin(rad(2 * m)) * (0.019993 - 0.000101 * t) +
        Math.sin(rad(3 * m)) * 0.000289;
    const omega = 125.04 - 1934.136 * t;
    const lambda = l0 + c - 0.00569 - 0.00478 * Math.sin(rad(omega));
    const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
    const eps = eps0 + 0.00256 * Math.cos(rad(omega));
    const decl = deg(Math.asin(Math.sin(rad(eps)) * Math.sin(rad(lambda))));
    const y = Math.tan(rad(eps / 2)) ** 2;
    const eqt =
        4 *
        deg(
            y * Math.sin(2 * rad(l0)) -
                2 * e * Math.sin(rad(m)) +
                4 * e * y * Math.sin(rad(m)) * Math.cos(2 * rad(l0)) -
                0.5 * y * y * Math.sin(4 * rad(l0)) -
                1.25 * e * e * Math.sin(2 * rad(m)),
        );
    return { decl, eqt };
}

/** The instant Fajr happens in Cairo on the given Cairo calendar date. */
function fajrInstant(key: string): Date {
    const [year, month, day] = key.split('-').map(Number);
    const base = Date.UTC(year, month - 1, day);
    const jd = julianDay(year, month, day);
    let hours = 0;
    for (let pass = 0; pass < 2; pass += 1) {
        const { decl, eqt } = sunAt(jd + hours / 24);
        const cosH =
            (-Math.sin(rad(FAJR_ANGLE)) - Math.sin(rad(CAIRO_LAT)) * Math.sin(rad(decl))) /
            (Math.cos(rad(CAIRO_LAT)) * Math.cos(rad(decl)));
        const hourAngle = deg(Math.acos(Math.min(1, Math.max(-1, cosH))));
        hours = 12 - eqt / 60 - CAIRO_LNG / 15 - hourAngle / 15;
    }
    return new Date(base + hours * 3600 * 1000);
}

/** The word of the day is the one whose Fajr has already passed in Cairo. */
function wordDayKey(now = new Date()): string {
    const key = dayKey(now);
    return now.getTime() >= fajrInstant(key).getTime() ? key : shiftDay(key, -1);
}

function secondsToNextFajr(now = new Date()): number {
    const key = dayKey(now);
    const todays = fajrInstant(key);
    const next = now.getTime() < todays.getTime() ? todays : fajrInstant(shiftDay(key, 1));
    return Math.max(0, Math.round((next.getTime() - now.getTime()) / 1000));
}

function two(n: number): string {
    return String(n).padStart(2, '0');
}

function clockText(seconds: number): string {
    const s = Math.max(0, seconds);
    return `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
}

function wordIndexFor(key: string): number {
    return hashOf(`klima:${key}`) % ANSWERS.length;
}

// ---------- sound ----------

function useBeeper(muted: boolean) {
    const ctxRef = useRef<AudioContext | null>(null);

    const context = useCallback((): AudioContext | null => {
        if (typeof window === 'undefined') return null;
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        if (!ctxRef.current) ctxRef.current = new Ctor();
        return ctxRef.current;
    }, []);

    // Mobile browsers only let audio start from a gesture. The first tap opens the
    // audio context for good, so the win sound a few seconds later is allowed.
    useEffect(() => {
        const unlock = () => {
            const ctx = context();
            if (!ctx) return;
            if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
            try {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                gain.gain.value = 0.0001;
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start();
                osc.stop(ctx.currentTime + 0.02);
            } catch {
                /* nothing to unlock */
            }
        };
        window.addEventListener('pointerdown', unlock, { once: true });
        window.addEventListener('keydown', unlock, { once: true });
        window.addEventListener('touchstart', unlock, { once: true });
        return () => {
            window.removeEventListener('pointerdown', unlock);
            window.removeEventListener('keydown', unlock);
            window.removeEventListener('touchstart', unlock);
        };
    }, [context]);

    return useCallback(
        (notes: { hz: number; at: number; length: number }[], wave: OscillatorType = 'sine', volume = 0.07) => {
            if (muted) return;
            const ctx = context();
            if (!ctx) return;
            const play = () => {
                const base = ctx.currentTime;
                notes.forEach(({ hz, at, length }) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = wave;
                    osc.frequency.value = hz;
                    const start = base + at;
                    gain.gain.setValueAtTime(0.0001, start);
                    gain.gain.exponentialRampToValueAtTime(volume, start + Math.min(0.004, length / 3));
                    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(start);
                    osc.stop(start + length + 0.03);
                });
            };
            if (ctx.state === 'suspended') {
                void ctx.resume().then(play).catch(() => undefined);
                return;
            }
            play();
        },
        [context, muted],
    );
}

const TAP = [{ hz: 920, at: 0, length: 0.023 }];
const DELETE_TAP = [{ hz: 610, at: 0, length: 0.028 }];
const SUBMIT = [
    { hz: 420, at: 0, length: 0.085 },
    { hz: 620, at: 0.065, length: 0.1 },
];
const WIN = [
    { hz: 523, at: 0, length: 0.12 },
    { hz: 659, at: 0.11, length: 0.12 },
    { hz: 784, at: 0.22, length: 0.16 },
    { hz: 1046, at: 0.36, length: 0.26 },
];
const LOSS = [
    { hz: 300, at: 0, length: 0.16 },
    { hz: 220, at: 0.14, length: 0.28 },
];

// ---------- shop ----------

type ShopItem = { id: 'freeze' | 'hint' | 'double'; name: string; price: number; detail: string };

const SHOP: ShopItem[] = [
    { id: 'freeze', name: 'تجميد السلسلة', price: 40, detail: 'يحافظ على سلسلتك لو فوّت يوم.' },
    { id: 'hint', name: 'تلميح أول حرف', price: 60, detail: 'يفتح أول حرف من كلمة النهاردة.' },
    { id: 'double', name: 'دبل الكوينز', price: 50, detail: 'مكافأة الحل النهاردة تبقى الضعف.' },
];

// ---------- small pieces ----------

const SHOP_ART: Record<ShopItem['id'] | 'shop', React.ReactNode> = {
    shop: <><path d="M5 8h14l1.5 13h-17L5 8Z" /><path d="M9 10V6a3 3 0 0 1 6 0v4" /></>,
    freeze: <path d="M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 3 3-3M9 20l3-3 3 3M4 10l4.3-1.2L7.1 4.5M17 19.5l-1.3-4.3 4.3-1.2M4 14l4.3 1.2L7 19.5M17 4.5l-1.3 4.3L20 10" />,
    hint: <><path d="M8.5 16v-2A6 6 0 1 1 15.5 14v2h-7Z" /><path d="M9 19h6m-5 3h4" /></>,
    double: <path d="m13.5 2-9 12H11l-.5 8 9-12H13l.5-8Z" />,
};

const BADGE_ART: Record<string, React.ReactNode> = {
    'أول كلمة': (
        <>
            <circle cx="12" cy="9" r="5" />
            <path d="m9.4 13.4-1.4 7.1L12 18l4 2.5-1.4-7.1" />
        </>
    ),
    '٣ أيام': <path d="M12 3c3 4 5.5 6.2 5.5 9.4A5.5 5.5 0 0 1 12 18a5.5 5.5 0 0 1-5.5-5.6C6.5 9.2 9 7 12 3Z" />,
    'أسبوع كامل': (
        <>
            <rect x="3.5" y="5" width="17" height="15" rx="3" />
            <path d="M8 3v4m8-4v4M3.5 10h17" />
            <path d="m9 15 2 2 4-4" />
        </>
    ),
    'من أول محاولة': <path d="m13.5 2-9 12H11l-.5 8 9-12H13l.5-8Z" />,
    '١٠ من أول محاولة': (
        <>
            <path d="m7 3 5 4 5-4v6a5 5 0 0 1-10 0V3Z" />
            <path d="M7 5H4.5v2.5A3.5 3.5 0 0 0 8 11" />
            <path d="M17 5h2.5v2.5A3.5 3.5 0 0 1 16 11" />
            <path d="M12 14v4m-3 3h6" />
        </>
    ),
};

function BadgeIcon({ name, off }: { name: string; off: boolean }) {
    return (
        <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className={off ? 'is-off' : undefined}
        >
            {BADGE_ART[name] ?? null}
        </svg>
    );
}

function ShopIcon({ name, size = 24 }: { name: keyof typeof SHOP_ART; size?: number }) {
    return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{SHOP_ART[name]}</svg>;
}

function skippedDays(last: string, current: string): number {
    return last ? Math.max(0, Math.round((Date.parse(current) - Date.parse(last)) / 86400000) - 1) : 0;
}

function Tiles({ guess, marks, tip }: { guess: string; marks?: Mark[]; tip?: { index: number; text: string; onClose: () => void } }) {
    const letters = guess.padEnd(WORD_LENGTH, ' ').split('').slice(0, WORD_LENGTH);
    return (
        <div className="wg-row">
            {tip ? (
                <button
                    type="button"
                    className="wg-tip"
                    style={{ '--tip-i': tip.index } as React.CSSProperties}
                    onClick={tip.onClose}
                >
                    {tip.text}
                </button>
            ) : null}
            {letters.map((letter, index) => (
                <div
                    key={index}
                    className={`wg-tile${marks ? ` is-${marks[index]}` : ''}${letter === ' ' ? ' is-empty' : ''}`}
                    style={marks ? { animationDelay: `${index * 70}ms` } : undefined}
                >
                    {letter === ' ' ? '' : letter}
                </div>
            ))}
        </div>
    );
}

// One frame for every panel: backdrop, card, title row, close button.
const HELP_WORD = 'تخمين';
const HELP_EXAMPLES: { state: Mark; index: number; label: string; text: string }[] = [
    { state: 'correct', index: 0, label: 'أخضر', text: 'الحرف في الكلمة وفي مكانه الصح' },
    { state: 'present', index: 2, label: 'أصفر', text: 'الحرف في الكلمة بس في مكان غلط' },
    { state: 'absent', index: 3, label: 'غامق', text: 'الحرف مش موجود في الكلمة' },
];

function HelpRow({ index, state }: { index: number; state: Mark }) {
    return (
        <div className="wg-row wg-help-row">
            {HELP_WORD.split('').map((letter, i) => (
                <div key={i} className={`wg-tile wg-help-tile${i === index ? ` is-${state}` : ''}`}>
                    {letter}
                </div>
            ))}
        </div>
    );
}

function VideoOverlay({ onClose }: { onClose: () => void }) {
    // The clip is the whole how-to-play: it opens on its own and closing it returns to the game.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    return createPortal(
        (
            <div className="wg-video-wrap" role="dialog" aria-label="شوف إزاي تلعب" onClick={onClose}>
                <div className="wg-video-card" onClick={(event) => event.stopPropagation()}>
                    <video
                        className="wg-video"
                        src="./6-how-to-play-2.mp4"
                        poster="./how-to-play-2.jpg"
                        controls
                        playsInline
                        preload="none"
                    />
                    <button type="button" className="wg-video-close" onClick={onClose} aria-label="اقفل">
                        اقفل ✕
                    </button>
                </div>
            </div>
        ),
        document.body,
    );
}

function ModalCard({ title, onClose, children, panel, big }: { title: string; onClose: () => void; children: React.ReactNode; panel?: string; big?: boolean }) {
    return (
        <div className={`wg-modal${panel ? ` is-${panel}` : ''}`} role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
            <div className="wg-modal-card" onClick={(event) => event.stopPropagation()}>
                <div className="wg-modal-top">
                    <span className={`wg-modal-title${big ? ' is-big' : ''}`}>{title}</span>
                    <button type="button" className="wg-icon" onClick={onClose} aria-label="إغلاق">
                        ✕
                    </button>
                </div>
                {children}
            </div>
        </div>
    );
}

const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const DOW = ['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'];

function MonthCalendar({
    today,
    history,
    offset,
    onShift,
}: {
    today: string;
    history: Record<string, DayRecord>;
    offset: number;
    onShift: (next: number) => void;
}) {
    const [year0, month0] = today.split('-').map(Number);
    const first = new Date(Date.UTC(year0, month0 - 1 + offset, 1));
    const year = first.getUTCFullYear();
    const month = first.getUTCMonth();
    const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const lead = (first.getUTCDay() + 1) % 7;
    const keyOf = (day: number) =>
        `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const cells: number[] = [
        ...Array.from({ length: lead }, () => 0),
        ...Array.from({ length: days }, (_, index) => index + 1),
    ];
    return (
        <div className="wg-cal">
            <div className="wg-cal-top">
                <button type="button" onClick={() => onShift(offset + 1)} aria-label="الشهر اللي بعده">
                    ›
                </button>
                <b>
                    {MONTHS[month]} {year}
                </b>
                <button type="button" onClick={() => onShift(offset - 1)} aria-label="الشهر اللي فات">
                    ‹
                </button>
            </div>
            <div className="wg-cal-grid">
                {DOW.map((day) => (
                    <span key={day} className="wg-cal-dow">
                        {day}
                    </span>
                ))}
                {cells.map((day, index) => {
                    if (!day) return <span key={`blank-${index}`} className="wg-cal-cell is-empty" />;
                    const record = history[keyOf(day)];
                    const state = record ? (record.won ? 'is-won' : 'is-lost') : '';
                    return (
                        <span key={keyOf(day)} className={`wg-cal-cell ${state}`} title={keyOf(day)}>
                            {day}
                        </span>
                    );
                })}
            </div>
        </div>
    );
}

// ---------- the page ----------

const COLLEGES: string[] = [
    'طب',
    'طب بيطري',
    'طب أسنان',
    'صيدلة',
    'تمريض',
    'علاج طبيعي',
    'هندسة',
    'حاسبات',
    'ذكاء اصطناعي',
    'علوم',
    'علوم أرض',
    'رياضة',
    'تجارة',
    'حقوق',
    'أداب',
    'تربية',
    'تربية رياضية',
    'زراعة',
    'دار علوم',
    'لسن',
    'إعلام',
    'آثار',
    'سياحة وفنادق',
    'خدمة اجتماعية',
    'تربية نوعية',
    'تربية طفولة',
    'تربية فنية',
    'اقتصاد وعلوم سياسية',
    'ألسن',
    'إرشاد زراعي',
    'علوم صحية',
    'تكنولوجيا حيوية',
    'فنون تطبيقية',
    'فنون جميلة',
    'تخطيط عمراني',
    'معهد فني',
    'معهد حاسب',
    'معهد تمريض',
    'أكاديمية بحرية',
    'كلية طيران',
    'علوم إدارية',
    'نظم معلومات',
    'ميكاترونيكس',
    'إلكترونيات',
    'طاقة',
    'بترول',
    'ثروة سمكية',
    'طب بيطري جامعة خاصة',
    'إعلام رقمي',
    'لغات وترجمة',
];

function Confetti() {
    const [alive, setAlive] = useState(true);
    useEffect(() => {
        const timer = setTimeout(() => setAlive(false), 1700);
        return () => clearTimeout(timer);
    }, []);
    if (!alive) return null;
    let reduced = false;
    try {
        reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
        reduced = false;
    }
    // A phone with animations turned off still gets the celebration: the strips
    // fade in place instead of falling.
    const colours = ['#4C9D68', '#B98B1D', '#F5DABF', '#0F3D3A'];
    return (
        <div className={reduced ? 'wg-confetti is-still' : 'wg-confetti'} aria-hidden="true">
            {Array.from({ length: 18 }, (_, index) => (
                <span
                    key={index}
                    style={{
                        insetInlineStart: `${(index * 5.4 + 2) % 100}%`,
                        animationDelay: `${(index % 6) * 80}ms`,
                        background: colours[index % colours.length],
                        transform: `rotate(${(index * 37) % 360}deg)`,
                    }}
                />
            ))}
        </div>
    );
}

function CollegePicker({ value, onPick }: { value: string; onPick: (next: string) => void }) {
    const [query, setQuery] = useState('');
    const needle = query.trim();
    const list = needle ? COLLEGES.filter((college) => college.includes(needle)) : COLLEGES;
    return (
        <div className="wg-college">
            <div className="wg-college-top">
                <span>كليتك (اختياري)</span>
                {value ? (
                    <button type="button" className="wg-college-chip" onClick={() => onPick('')}>
                        {value}
                        <i aria-hidden="true">✕</i>
                    </button>
                ) : null}
            </div>
            <input
                value={query}
                placeholder="دوّر على كليتك"
                aria-label="دوّر على كليتك"
                onChange={(event) => setQuery(event.target.value)}
            />
            {list.length === 0 ? (
                <p className="wg-modal-note">مفيش كلية بالاسم ده.</p>
            ) : (
                <div className="wg-college-list" role="listbox" aria-label="الكليات">
                    {list.map((college) => (
                        <button
                            type="button"
                            key={college}
                            role="option"
                            aria-selected={college === value}
                            className={college === value ? 'is-on' : ''}
                            onClick={() => onPick(college)}
                        >
                            {college}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

// ---------- installing the game ----------
// The line, the guide and the "already shown" flag are the same copy in one place.
const INSTALL_LINE = 'تثبت تطبيق اللعبة عندك؟';
const INSTALL_SEEN_KEY = 'kelma.install.v1';

function installSeen(): boolean {
    try {
        return localStorage.getItem(INSTALL_SEEN_KEY) === '1';
    } catch {
        // No storage: stay quiet rather than nag on every win.
        return true;
    }
}

function markInstallSeen(): void {
    try {
        localStorage.setItem(INSTALL_SEEN_KEY, '1');
    } catch {
        /* nothing to save */
    }
}

// Daily reminder subscription: asked once, after a win, never on a device it can't serve.
const PUSH_KEY = 'kelma.push.v1';
const VAPID_PUBLIC = 'BDnRPut0kuuLPJfdAXod-9KSBKxcqziMoPSn7CYkzVhYM2quokNS0ylki49e_XOutIUa9eJP-EIOY-sgBOcC7iY';

function pushAsked(): boolean {
    try {
        return localStorage.getItem(PUSH_KEY) === '1';
    } catch {
        return true;
    }
}

function markPushAsked(): void {
    try {
        localStorage.setItem(PUSH_KEY, '1');
    } catch {
        /* nothing to save */
    }
}

function pushPossible(): boolean {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return false;
    // iPhone only delivers pushes to an installed app, so never ask outside it.
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (ios && !inStandalone()) return false;
    return true;
}

function urlB64ToBytes(base64: string): Uint8Array {
    const pad = '='.repeat((4 - (base64.length % 4)) % 4);
    const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
}

// Once the game has ever run as an installed app on this device, it is installed.
const INSTALLED_KEY = 'kelma.installed.v1';

function installedBefore(): boolean {
    try {
        return localStorage.getItem(INSTALLED_KEY) === '1';
    } catch {
        return false;
    }
}

function markInstalled(): void {
    try {
        localStorage.setItem(INSTALLED_KEY, '1');
    } catch {
        /* nothing to save */
    }
}

function isAppleMobile(): boolean {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && 'ontouchend' in document);
}

// Inside the installed app there is nothing to install, so the card stays away.
function inStandalone(): boolean {
    try {
        if (window.matchMedia('(display-mode: standalone)').matches) return true;
    } catch {
        /* no matchMedia */
    }
    return Boolean((navigator as any).standalone);
}

// The name is the one thing a player should never type twice on the same device.
// localStorage can be cleared by a browser clean-up or an eviction, so the name
// and the device id are mirrored in a cookie and read back from it.
const NAME_COOKIE = 'kelma_name';
const PID_COOKIE = 'kelma_pid';

function readCookie(key: string): string {
    try {
        const hit = document.cookie.split('; ').find((row) => row.startsWith(key + '='));
        return hit ? decodeURIComponent(hit.slice(key.length + 1)) : '';
    } catch {
        return '';
    }
}

function writeCookie(key: string, value: string): void {
    if (!value) return;
    try {
        document.cookie = `${key}=${encodeURIComponent(value)}; path=/; max-age=${60 * 60 * 24 * 730}; SameSite=Lax`;
    } catch {
        /* cookies blocked: localStorage is still the main store */
    }
}

// The one-time intro is remembered in both stores too, so a wiped localStorage
// does not replay it for someone who has played before.
const INTRO_KEY = 'kelma-intro-seen';
const INTRO_COOKIE = 'kelma_intro';

function introSeen(): boolean {
    try {
        if (localStorage.getItem(INTRO_KEY)) return true;
    } catch {
        /* storage blocked */
    }
    return readCookie(INTRO_COOKIE) === '1';
}

function markIntroSeen(): void {
    try {
        localStorage.setItem(INTRO_KEY, '1');
    } catch {
        /* storage blocked */
    }
    writeCookie(INTRO_COOKIE, '1');
}

// The colour lessons: one line each, taught once on this device.
const TIPS_KEY = 'kelma.tips.v1';
const TIP_TEXT: Record<string, string> = {
    correct: 'الحرف ده صح، وفي نفس مكانه في الكلمة المطلوبة.',
    present: 'الحرف ده موجود في الكلمة المطلوبة، بس في مكان تاني.',
    absent: 'الحرف ده مش في الكلمة المطلوبة خالص.',
};

function tipsSeen(): string[] {
    try {
        const raw = localStorage.getItem(TIPS_KEY);
        const list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list : ['correct', 'present', 'absent'];
    } catch {
        // No storage: stay quiet rather than teach the same colour twice.
        return ['correct', 'present', 'absent'];
    }
}

function markTipSeen(colour: string): void {
    try {
        const list = tipsSeen();
        if (!list.includes(colour)) {
            list.push(colour);
            localStorage.setItem(TIPS_KEY, JSON.stringify(list));
        }
    } catch {
        /* nothing to save */
    }
}

// Called on every profile write: an empty name never overwrites a saved one.
function rememberName(name: string, pid?: string): void {
    const clean = (name || '').trim().slice(0, 40);
    if (clean) writeCookie(NAME_COOKIE, clean);
    if (pid) writeCookie(PID_COOKIE, pid);
}

// The permanent line: the same words on the results screen and inside طريقة اللعب.
function InstallLine({ onClick }: { onClick: () => void }) {
    return (
        <button type="button" className="wg-install-line" onClick={onClick}>
            {INSTALL_LINE}
        </button>
    );
}

// After the first win, once per device: the same line plus a تثبيت button.
function InstallTip({ onOpen, onDismiss }: { onOpen: () => void; onDismiss: () => void }) {
    return (
        <div className="wg-end-install">
            <span>{INSTALL_LINE}</span>
            <button type="button" className="wg-install-go" onClick={onOpen}>
                تثبيت
            </button>
            <button type="button" className="wg-install-x" aria-label="إغلاق" onClick={onDismiss}>
                ×
            </button>
        </div>
    );
}

// Three small diagrams: the browser bar, the three dots, and the menu line.
// Drawn, not screenshots, so nothing pretends to be his phone.
function InstallGuide() {
    return (
        <>
            <ol className="wg-install-steps">
                <li>
                    <span className="wg-install-art" aria-hidden="true">
                        <svg viewBox="0 0 64 44" width="64" height="44" fill="none" stroke="#F5DABF" strokeWidth="1.5" strokeLinecap="round">
                            <rect x="1.5" y="1.5" width="61" height="41" rx="7" />
                            <path d="M1.5 17.5h61" />
                            <path d="M7 9h24" stroke="rgba(245,218,191,0.45)" />
                            <circle cx="56" cy="6" r="1.3" fill="#F5DABF" stroke="none" />
                            <circle cx="56" cy="9" r="1.3" fill="#F5DABF" stroke="none" />
                            <circle cx="56" cy="12" r="1.3" fill="#F5DABF" stroke="none" />
                            <path d="M8 24h48M8 30h40M8 36h44" stroke="rgba(245,218,191,0.30)" />
                        </svg>
                    </span>
                    <p>افتح اللعبة من كروم</p>
                </li>
                <li>
                    <span className="wg-install-art" aria-hidden="true">
                        <svg viewBox="0 0 64 44" width="64" height="44" fill="none">
                            <circle cx="32" cy="22" r="17" fill="rgba(245,218,191,0.14)" stroke="#F5DABF" strokeWidth="1.5" />
                            <circle cx="32" cy="14" r="2.4" fill="#F5DABF" />
                            <circle cx="32" cy="22" r="2.4" fill="#F5DABF" />
                            <circle cx="32" cy="30" r="2.4" fill="#F5DABF" />
                        </svg>
                    </span>
                    <p>دوس على الزراير التلاتة فوق</p>
                </li>
                <li>
                    <span className="wg-install-art" aria-hidden="true">
                        <svg viewBox="0 0 64 44" width="64" height="44" fill="none" stroke="rgba(245,218,191,0.42)" strokeWidth="1.3">
                            <rect x="5" y="2" width="54" height="12" rx="4" />
                            <rect x="5" y="16" width="54" height="12" rx="4" fill="#F5DABF" stroke="#F5DABF" />
                            <rect x="5" y="30" width="54" height="12" rx="4" />
                            <rect x="10" y="20" width="4" height="4" rx="1" fill="#0F3D3A" stroke="none" />
                            <path d="M12 19.4v5.2M9.4 22h5.2" stroke="#0F3D3A" strokeWidth="1.2" />
                            <path d="M20 22h26" stroke="#0F3D3A" strokeWidth="1.6" />
                            <path d="M11 8h22M11 36h22" stroke="rgba(245,218,191,0.38)" />
                        </svg>
                    </span>
                    <p>
                        اختار Install and create shortcut (أو «تثبيت التطبيق» لو الكروم عربي)
                    </p>
                </li>
            </ol>
            <p className="wg-modal-note">ده بيفتح اللعبة على طول من غير ما تدور عليها في المتصفح.</p>
        </>
    );
}

export function App() {
    const useStored = (typeof useLocalState === 'function'
        ? useLocalState
        : (key: string, initial: unknown) => {
              const [value, setValue] = useState(initial);
              return [value, setValue, { ready: true, message: '' }] as unknown[];
          }) as (
        key: string,
        initial: unknown,
    ) => [any, (next: any) => void, { ready: boolean; message: string }];

    const [progress, setSavedProgress, progressSaved] = useStored('klima.progress.v2', EMPTY_PROGRESS);
    const [profile, setSavedProfile] = useStored('klima.profile.v2', START_PROFILE);
    // Test mode keeps its own copies in memory, so the saved ones never move.
    const [testProgress, setTestProgress] = useState<Progress>(EMPTY_PROGRESS);
    const [testProfile, setTestProfile] = useState<Profile>(START_PROFILE);
    const [round, setRound] = useState(0);

    const today = wordDayKey();
    // Test rounds walk on to the next word so a replay is a real round.
    const answerIndex = (wordIndexFor(today) + (TEST_MODE ? round : 0)) % ANSWERS.length;

    const [draft, setDraft] = useState('');
    const draftRef = useRef('');
    const [modal, setModal] = useState<'help' | 'intro' | 'name' | 'stats' | 'hint' | 'settings' | 'shop' | 'board' | 'install' | null>(null);
    const [peek, setPeek] = useState(false);
    // On a win the answer under the grid opens for a moment before the results
    // take the screen, so the word is actually seen.
    const [reveal, setReveal] = useState(false);
    const revealTimer = useRef<number | null>(null);
    // When today's board became playable: the start of the solve time.
    const startRef = useRef(0);
    const [shopMessage, setShopMessage] = useState('');
    // The name screen comes back on every fresh open until a name is set, but a
    // dismissal holds for the rest of that visit: it never re-opens on its own
    // inside one page load.
    const nameDismissed = useRef(false);
    // The install row on the results screen, the same on a win and on a loss.
    const [installRow, setInstallRow] = useState(true);
    // The first-win invitation: a card, once per device, and only with a name.
    const [installCard, setInstallCard] = useState(false);
    const [pushCard, setPushCard] = useState(false);
    const pushAfterInstall = useRef(false);
    const [notifyPermission, setNotifyPermission] = useState<string>(() =>
        typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
    );
    // Reminders are on only while this device really holds a push subscription,
    // so the switch always reads the subscription instead of a saved flag.
    const [remindersOn, setRemindersOn] = useState(false);
    // The colour lesson for the newest guess: anchored to its first tile.
    const [tip, setTip] = useState<{ row: number; index: number; text: string } | null>(null);
    const [installEvt, setInstallEvt] = useState<any>(null);
    const installWaitsForName = useRef(false);
    const openInstall = () => {
        markInstallSeen();
        setModal('install');
    };
    // A lesson clears itself so it never sits in the way of the next guess.
    useEffect(() => {
        if (!tip) return;
        const id = window.setTimeout(() => setTip(null), 6000);
        return () => window.clearTimeout(id);
    }, [tip]);

    // A run from the home-screen icon proves the app is installed: remember it for good.
    useEffect(() => {
        if (inStandalone()) markInstalled();
        const related = (navigator as any).getInstalledRelatedApps;
        if (typeof related === 'function') {
            related
                .call(navigator)
                .then((apps: unknown[]) => {
                    if (Array.isArray(apps) && apps.length > 0) markInstalled();
                })
                .catch(() => undefined);
        }
    }, []);

    // Chrome/Android hands the real install prompt over here; iPhone has no such API.
    useEffect(() => {
        const grab = (event: Event) => {
            event.preventDefault();
            setInstallEvt(event);
        };
        const done = () => {
            markInstallSeen();
            setInstallCard(false);
        };
        window.addEventListener('beforeinstallprompt', grab);
        window.addEventListener('appinstalled', done);
        return () => {
            window.removeEventListener('beforeinstallprompt', grab);
            window.removeEventListener('appinstalled', done);
        };
    }, []);
    const [lbTab, setLbTab] = useState<'all' | 'colleges'>('all');
    const [boardAll, setBoardAll] = useState<AllTimeRow[] | null>(null);
    const [boardToday, setBoardToday] = useState<TodayRow[] | null>(null);
    const [boardColleges, setBoardColleges] = useState<CollegeRow[] | null>(null);
    const [namedCount, setNamedCount] = useState<number | null>(null);
    const [lbError, setLbError] = useState('');
    const [collegeDraft, setCollegeDraft] = useState('');
    const [calOffset, setCalOffset] = useState(0);
    const [nameDraft, setNameDraft] = useState('');
    const [adminOpen, setAdminOpen] = useState(false);
    const [adminCode, setAdminCode] = useState('');
    const [adminMsg, setAdminMsg] = useState('');
    const [adminWord, setAdminWord] = useState('');
    // The play count is his own number: it shows only once the admin code is in,
    // and stays unlocked on this device afterwards.
    const [adminUnlocked, setAdminUnlocked] = useState(() => {
        try {
            return localStorage.getItem('kelma.admin.v1') === '1';
        } catch {
            return false;
        }
    });
    const [adminAsk, setAdminAsk] = useState(false);
    const [adminTry, setAdminTry] = useState('');
    const [adminState, setAdminState] = useState<'idle' | 'busy' | 'bad'>('idle');
    const [wordOverride, setWordOverride] = useState('');
    // Second and last name ask: once, on the end screen of the first finished round.
    const [deleteStep, setDeleteStep] = useState(0);
    const [collegeOpen, setCollegeOpen] = useState(false);
    // True once the player picks or clears a college in this session: until then a
    // save must not write an empty value over the one already stored.
    const collegeTouched = useRef(false);
    const collegeToSave = () => (collegeTouched.current ? collegeDraft.trim() : me.college || '');
    // The name/college pushes still in flight: the board waits for them so it
    // never shows the old name right after a save.
    const pendingPush = useRef<Promise<unknown> | null>(null);
    const [installOpen, setInstallOpen] = useState(false);
    const [installed, setInstalled] = useState(false);
    // Nothing is scored until today's word has come back from the server.
    const [wordState, setWordState] = useState<'loading' | 'ok' | 'missing' | 'error'>('loading');
    const wordFails = useRef(0);
    const [wordTry, setWordTry] = useState(0);
    const wordLoaded = wordState === 'ok' || wordState === 'missing';
    // The guess dictionary is its own file, fetched after the first paint.
    const [dictReady, setDictReady] = useState(() => acceptedReady());
    // The dictionary may still be on its way: the check button stays live and the
    // guess waits in a queue instead of costing the player an attempt.
    const [dictTry, setDictTry] = useState(0);
    const [dictFailed, setDictFailed] = useState(false);
    const pendingSubmit = useRef(false);
    const [counter, setCounter] = useState<{ entered: number; solved: number } | null>(null);

    // A word set from the admin panel wins over the built-in pick for today.
    const overrideWord = wordOverride.trim();
    // A locally picked word is only allowed when the day genuinely has no row: an
    // unanswered request must never turn into a different word for the player.
    const localWordAllowed = wordState === 'missing';
    const answer = overrideWord.length === WORD_LENGTH ? normalise(overrideWord) : localWordAllowed ? ANSWERS[answerIndex] : '';
    const answerDisplay = overrideWord.length === WORD_LENGTH ? overrideWord : localWordAllowed ? DISPLAY[answerIndex] : '';
    const shopButton = useRef<HTMLButtonElement>(null);
    const [error, setError] = useState<string | null>(null);
    const [shake, setShake] = useState(0);
    const [toast, setToast] = useState<{ id: number; text: string; tone: 'info' | 'win' | 'bad'; ms?: number } | null>(null);
    const [secondsLeft, setSecondsLeft] = useState(() => secondsToNextFajr());
    const [confetti, setConfetti] = useState(0);

    const savedProgress = TEST_MODE ? testProgress : progress;
    const savedProfile = TEST_MODE ? testProfile : profile;
    const writeProgress = useCallback(
        (next: Progress) => {
            if (TEST_MODE) setTestProgress(next);
            else setSavedProgress(next);
        },
        [],
    );
    const writeProfile = useCallback(
        (next: Profile) => {
            rememberName(next.name, next.pid);
            if (TEST_MODE) setTestProfile(next);
            else setSavedProfile(next);
        },
        [],
    );
    const stored: Progress = savedProgress && typeof savedProgress === 'object' ? savedProgress : EMPTY_PROGRESS;
    const state: Progress = stored.date === today ? stored : { ...EMPTY_PROGRESS, date: today };
    const me: Profile = { ...START_PROFILE, ...(savedProfile && typeof savedProfile === 'object' ? savedProfile : {}) };
    // The name is asked after the clip, then once more on the first finished round.
    const askedOnEnd = useRef(false);

    const beep = useBeeper(Boolean(me.mute));

    const playing = state.status === 'playing';
    const guesses = state.guesses ?? [];
    const firstHint = wordState === 'ok' && me.played === 0 && guesses.length === 0;

    // One-off balance change: the starting wallet is 40 now, so every saved
    // profile above that drops to 40 exactly once (eco marks it as done).
    useEffect(() => {
        const saved = savedProfile && typeof savedProfile === 'object' ? (savedProfile as Profile) : null;
        if (!saved || saved.eco) return;
        writeProfile({ ...me, coins: me.coins > 40 ? 40 : me.coins, eco: 1 });
    }, [savedProfile, me, writeProfile]);

    // A new phone, a cleared browser, or a profile saved before the streak started
    // tracking its last day all lose the run. The board row already knows the last
    // day he played and the streak it ended on, so the device asks for it once and
    // keeps the run instead of showing zero.
    const streakSynced = useRef(false);
    useEffect(() => {
        if (TEST_MODE || streakSynced.current || !SCORES_API.url || !SCORES_API.key) return;
        if (!me.pid) return;
        streakSynced.current = true;
        const pid = me.pid;
        void (async () => {
            try {
                const res = await fetchWithTimeout(`${SCORES_API.url}/rest/v1/scores?id=eq.${pid}&select=day,streak&order=day.desc&limit=1`, {
                    headers: { apikey: SCORES_API.key, Authorization: `Bearer ${SCORES_API.key}` },
                });
                if (!res.ok) return;
                const rows = (await res.json()) as { day?: string; streak?: number }[];
                const row = rows[0];
                if (!row || !row.day) return;
                if (me.lastWin && row.day <= me.lastWin) return;
                const serverStreak = Math.max(0, Number(row.streak) || 0);
                writeProfile({
                    ...me,
                    lastWin: row.day,
                    // The board row is the only dated record of the run, so its
                    // streak is the one to carry. Best keeps the higher of the two.
                    streak: serverStreak,
                    best: Math.max(me.best || 0, serverStreak),
                });
            } catch {
                // Offline: the device keeps the run it already has.
            }
        })();
    }, [me, writeProfile]);

    // A device that lost its college (a wiped browser, an old profile, a save made
    // before the profile arrived) asks the board row for it once and puts it back.
    const collegeRestored = useRef(false);
    useEffect(() => {
        if (TEST_MODE || collegeRestored.current || !SCORES_API.url || !SCORES_API.key) return;
        if (!me.pid) return;
        if (me.college) {
            collegeRestored.current = true;
            return;
        }
        collegeRestored.current = true;
        const pid = me.pid;
        void (async () => {
            try {
                const res = await fetchWithTimeout(
                    `${SCORES_API.url}/rest/v1/scores?id=eq.${pid}&select=college&order=day.desc&limit=1`,
                    { headers: { apikey: SCORES_API.key, Authorization: `Bearer ${SCORES_API.key}` } },
                );
                if (!res.ok) return;
                const rows = (await res.json()) as { college?: string | null }[];
                const college = (rows[0]?.college ?? '').trim();
                if (college) writeProfile({ ...me, college });
            } catch {
                // Offline: the device keeps whatever it has.
            }
        })();
    }, [me, writeProfile]);

    // The college is written to the player row once per load, so a college picked
    // before the first round still lands on the board.
    const collegeSynced = useRef(false);
    useEffect(() => {
        if (collegeSynced.current || TEST_MODE) return;
        if (!me.pid || !me.college) return;
        collegeSynced.current = true;
        pushCollege(me.pid, me.college).catch(() => undefined);
    }, [me.pid, me.college]);

    // A saved name comes back from the cookie when the profile lost it, and a
    // profile that already has a name seeds the cookie on the first load after
    // this update, so the fallback exists before it is ever needed.
    const nameRestored = useRef(false);
    useEffect(() => {
        if (me.name) {
            rememberName(me.name, me.pid);
            return;
        }
        if (nameRestored.current) return;
        nameRestored.current = true;
        const fromCookie = readCookie(NAME_COOKIE);
        if (!fromCookie) return;
        writeProfile({ ...me, name: fromCookie, pid: me.pid || readCookie(PID_COOKIE) });
    }, [me.name, me.pid, me, writeProfile]);

    // First visit on a device: show «إزاي تلعب» once, then remember it.
    useEffect(() => {
        if (!introSeen()) {
            markIntroSeen();
            setModal('intro');
            return;
        }
    }, []);

    // Roll the day over at Cairo Fajr.
    useEffect(() => {
        if (!progressSaved.ready) return;
        if (stored.date === today) return;
        writeProgress({ ...EMPTY_PROGRESS, date: today });
        draftRef.current = '';
        setDraft('');
    }, [progressSaved.ready, stored.date, today, writeProgress]);

    useEffect(() => {
        const id = setInterval(() => setSecondsLeft(secondsToNextFajr()), 1000);
        return () => clearInterval(id);
    }, []);

    // The guess dictionary is a separate file so the page paints without it.
    useEffect(() => {
        if (dictReady) return;
        const script = document.createElement('script');
        // index.html names the dictionary file, so a renamed build still loads it.
        script.src = (window as any).__KELMA_DICT__ || 'dict2.js';
        script.async = true;
        script.onload = () => {
            const ok = acceptedReady();
            setDictReady(ok);
            setDictFailed(!ok);
        };
        script.onerror = () => setDictFailed(true);
        document.head.appendChild(script);
        return () => {
            script.onload = null;
            script.onerror = null;
        };
    }, [dictReady, dictTry]);


    // Today's word can be overridden from the admin panel; otherwise the built-in pick stands.
    useEffect(() => {
        let alive = true;
        let retry: number | null = null;
        setWordState('loading');
        // A one-second blip should never reach the player: try twice, quietly, before saying anything.
        const failed = () => {
            wordFails.current += 1;
            if (wordFails.current <= 2) {
                retry = window.setTimeout(() => {
                    if (alive) setWordTry((n) => n + 1);
                }, 1200 * wordFails.current);
                return;
            }
            setWordState('error');
        };
        loadDayOverride(today)
            .then((found) => (found.state === 'missing' ? pickDayWord(today) : found))
            .then((found) => {
                if (!alive) return;
                if (found.state === 'word') {
                    wordFails.current = 0;
                    setWordOverride(found.word);
                    setWordState('ok');
                } else if (found.state === 'missing') {
                    wordFails.current = 0;
                    setWordState('missing');
                } else {
                    failed();
                }
            })
            .catch(() => {
                if (alive) failed();
            });
        return () => {
            alive = false;
            if (retry !== null) window.clearTimeout(retry);
        };
    }, [today, wordTry]);

    // The code is checked in the database, never in this page. Setting today's
    // word to the word already in play changes nothing, so a right code proves
    // itself with no side effect; a wrong one comes back as «wrong code».
    const unlockAdmin = useCallback(async () => {
        const code = adminTry.trim();
        if (!code || !wordLoaded) return;
        setAdminState('busy');
        const out = await adminSetWord(code, today, answerDisplay);
        if (out.ok) {
            setAdminUnlocked(true);
            setAdminAsk(false);
            setAdminState('idle');
            setAdminTry('');
            try {
                localStorage.setItem('kelma.admin.v1', '1');
            } catch {
                /* storage blocked */
            }
        } else {
            setAdminState('bad');
        }
    }, [adminTry, answerDisplay, today, wordLoaded]);

    // The daily counter is read only when someone is allowed to see it.
    useEffect(() => {
        if (!PUBLIC_STATS && !adminOpen && !adminUnlocked) return;
        let alive = true;
        loadDayCounter(today)
            .then((row) => {
                if (alive && row) setCounter(row);
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [today, adminOpen, adminUnlocked]);

    // The board is read when it opens, and ranked in the database.
    useEffect(() => {
        if (modal !== 'board') return;
        let alive = true;
        setLbError('');
        setBoardAll(null);
        setBoardToday(null);
        setBoardColleges(null);
        (async () => {
            try {
                // A name just saved must land before the board reads it back.
                if (pendingPush.current) await pendingPush.current.catch(() => undefined);
                const [all, todayRows, colleges] = await Promise.all([loadAllTime(), loadToday(today, me.pid), loadColleges(today)]);
                if (!alive) return;
                setBoardAll(all);
                setBoardToday(todayRows);
                setBoardColleges(colleges);
            } catch {
                try {
                    const rows = await fetchScoreRows(today);
                    if (!alive) return;
                    const local = localBoard(rows, me.pid);
                    setBoardAll(local.all);
                    setBoardToday(local.today);
                    setBoardColleges(local.colleges);
                    setNamedCount(new Set(rows.filter((row) => hasName(row.name)).map((row) => row.id)).size);
                } catch (error) {
                    if (alive) setLbError((error as Error).message || 'مش قادر أجيب النتايج');
                }
            }
        })();
        return () => {
            alive = false;
        };
    }, [modal, today, me.pid]);

    // The share text names the leader, so the board is read once the round is done.
    useEffect(() => {
        if (state.status === 'playing' || !SCORES_API.url) return;
        let alive = true;
        loadAllTime()
            .then((rows) => {
                if (alive) setBoardAll((current) => current ?? rows);
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [state.status]);

    // How many of today's players set a name: the other half of his own number.
    useEffect(() => {
        if (!adminUnlocked && !PUBLIC_STATS) return;
        let alive = true;
        loadNamedCount(today)
            .then((n) => {
                if (alive && typeof n === 'number') setNamedCount(n);
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [today, adminUnlocked]);

    // The pickers start from whatever the player already saved, and the board's
    // rename box shows the current name instead of opening empty.
    useEffect(() => {
        if (modal === 'name' || modal === 'settings' || modal === 'account') {
            setCollegeDraft((current) => (current ? current : me.college || ''));
        }
        if (modal === 'board' || modal === 'name' || modal === 'account') {
            setNameDraft((current) => (current ? current : me.name || ''));
        }
    }, [modal, me.college, me.name]);

    useEffect(() => {
        if (!toast) return;
        const id = setTimeout(() => setToast(null), toast.ms ?? 4200);
        return () => clearTimeout(id);
    }, [toast]);

    useEffect(
        () => () => {
            if (revealTimer.current) window.clearTimeout(revealTimer.current);
        },
        [],
    );

    // The solve clock starts when the round can actually be played, and it is kept
    // on the device so a reload mid-round does not restart it.
    useEffect(() => {
        if (!playing || !wordLoaded || !dictReady || startRef.current) return;
        try {
            const raw = localStorage.getItem('klima.start');
            const saved = raw ? (JSON.parse(raw) as { day?: string; at?: number }) : null;
            if (saved && saved.day === today && typeof saved.at === 'number' && saved.at > 0) {
                startRef.current = saved.at;
                return;
            }
        } catch {
            /* storage blocked */
        }
        const at = Date.now();
        startRef.current = at;
        try {
            localStorage.setItem('klima.start', JSON.stringify({ day: today, at }));
        } catch {
            /* storage blocked */
        }
    }, [playing, wordLoaded, dictReady, today]);

    const say = useCallback((text: string, tone: 'info' | 'win' | 'bad' = 'info') => {
        setToast({ id: Date.now(), text, tone });
    }, []);

    // A result that waited for a name goes up as soon as the name does, so the
    // board never holds a row without one.
    const flushPending = useCallback(
        (name: string) => {
            const pending = me.pending;
            const clean = name.trim().slice(0, 40);
            if (TEST_MODE || !me.pid || !pending || !clean || pending.day !== today) return;
            pushScore({
                id: me.pid,
                name: clean,
                streak: pending.streak,
                guesses: pending.guesses,
                day: pending.day,
                level: levelOfXp(xpOf(me.history || {})),
            })
                .then((result) => {
                    if (result === 'saved' && pending.secs) pushScoreTime(me.pid, pending.day, pending.secs).catch(() => undefined);
                    if (result === 'failed') {
                        say('النتيجة محفوظة على الجهاز، بس مش قادر أوصلها للسيرفر دلوقتي.', 'bad');
                    }
                })
                .catch(() => undefined);
        },
        [me, say, today],
    );

    const letterMarks = useMemo(() => {
        const best: Record<string, Mark> = {};
        const rank: Record<Mark, number> = { absent: 0, present: 1, correct: 2 };
        guesses.forEach((guess) => {
            scoreGuess(guess, answer).forEach((mark, index) => {
                // Colour the key the fold points at, so أ lights up ا as well.
                const letter = normalise(guess[index] ?? '');
                if (!letter) return;
                if (!best[letter] || rank[mark] > rank[best[letter]]) best[letter] = mark;
            });
        });
        return best;
    }, [guesses, answer]);

    // The reminder card shows at most twice per device, then stops for good.
    const pushShownEnough = useCallback(() => {
        try {
            return Number(localStorage.getItem('kelma.push.n') || '0') >= 2;
        } catch {
            return true;
        }
    }, []);
    const showPushCard = useCallback(() => {
        if (pushShownEnough()) return;
        try {
            localStorage.setItem('kelma.push.n', String(Number(localStorage.getItem('kelma.push.n') || '0') + 1));
        } catch {
            /* nothing to save */
        }
        setPushCard(true);
    }, [pushShownEnough]);
    const closePushCard = useCallback(() => {
        setPushCard(false);
        markPushAsked();
    }, []);

    const finish = useCallback(
        (won: boolean, usedGuesses: string[]) => {
            const attempts = usedGuesses.length;
            const firstTry = won && attempts === 1;
            const gap = skippedDays(me.lastWin, today);
            const canContinue = Boolean(me.lastWin) && me.lastWin <= today && gap <= me.freezes;
            const spentFreezes = won && canContinue ? gap : 0;
            // A loss ends the run: the streak drops to zero for today and stays
            // there. Best and the solved count keep what they already earned.
            const nextStreak = won ? (canContinue ? me.streak + 1 : 1) : 0;
            const reward = won ? 20 + (MAX_GUESSES - attempts) * 5 : 5;
            const coins = me.coins + (me.double ? reward * 2 : reward);
            const pid = me.pid || makeId();
            // Seconds from the board being ready to the winning guess: the tie-break
            // for today's list. A missing start time leaves the time unrecorded.
            const secs = won && startRef.current ? Math.max(1, Math.round((Date.now() - startRef.current) / 1000)) : null;
            const nextHistory = { ...(me.history || {}), [today]: { won, guesses: attempts } };
            const boardName = (me.name || '').trim().slice(0, 40);
            // No name, no row: the result waits on the device until he picks one.
            const pendingRow = won && !boardName ? { day: today, streak: nextStreak, guesses: attempts, secs } : undefined;
            writeProfile({
                ...me,
                pid,
                streak: nextStreak,
                best: Math.max(me.best || 0, nextStreak),
                golden: me.golden + (firstTry ? 1 : 0),
                coins,
                solved: me.solved + (won ? 1 : 0),
                played: me.played + 1,
                lastWin: today,
                freezes: me.freezes - spentFreezes,
                double: false,
                history: nextHistory,
                pending: pendingRow,
            });
            if (!TEST_MODE) {
                // The day entry goes first: the server reads it to tell a win from a
                // loss, and it is the only thing that decides the streak it stores.
                const entry = postEntry(today, pid, won).catch(() => undefined);
                if (boardName) {
                    void entry
                        .then(() =>
                            pushScore({
                                id: pid,
                                name: boardName,
                                streak: nextStreak,
                                guesses: attempts,
                                day: today,
                                level: levelOfXp(xpOf(nextHistory)),
                            }),
                        )
                        .then((result) => {
                            if (result === 'saved' && secs) pushScoreTime(pid, today, secs).catch(() => undefined);
                            // The college lives on the player row, so it goes up with the result.
                            if (result === 'saved' && me.college) pushCollege(pid, me.college).catch(() => undefined);
                            if (result === 'failed') {
                                say('النتيجة محفوظة على الجهاز، بس مش قادر أوصلها للسيرفر دلوقتي.', 'bad');
                            }
                        })
                        .catch(() => undefined);
                }
            }
            writeProgress({ date: today, guesses: usedGuesses, status: won ? 'won' : 'lost', hinted: state.hinted });
            if (won) {
                setConfetti((count) => count + 1);
                beep(WIN);
                say(`صح! الإجابة كانت ${answerDisplay}. +${me.double ? reward * 2 : reward} كوينز`, 'win');
                // The strip opens on the win and holds before the results come in.
                if (revealTimer.current) window.clearTimeout(revealTimer.current);
                setReveal(true);
                revealTimer.current = window.setTimeout(() => {
                    revealTimer.current = null;
                    setReveal(false);
                }, 1200);
            } else {
                beep(LOSS);
            }
            // After a round the cards take turns: the install card first, then the
            // reminder once it is gone. Neither can cancel the other.
            const wantsInstall =
                !installSeen() && !inStandalone() && !installedBefore() && (Boolean(installEvt) || isAppleMobile());
            const wantsPush = !pushAsked() && !pushShownEnough() && pushPossible() && Notification.permission === 'default';
            if (wantsInstall && !me.name) {
                installWaitsForName.current = true;
                if (wantsPush) pushAfterInstall.current = true;
            } else if (wantsInstall) {
                if (wantsPush) pushAfterInstall.current = true;
                window.setTimeout(() => {
                    setInstallCard(true);
                    setInstallRow(false);
                }, won ? 1500 : 900);
            } else if (wantsPush) {
                window.setTimeout(() => showPushCard(), 1200);
            }
        },
        [answerDisplay, beep, me, writeProfile, writeProgress, say, state.hinted, today],
    );

    const enableReminders = useCallback(async () => {
        setPushCard(false);
        markPushAsked();
        try {
            const permission = await Notification.requestPermission();
            setNotifyPermission(permission);
            if (permission !== 'granted') return;
            const reg = await navigator.serviceWorker.ready;
            const existing = await reg.pushManager.getSubscription();
            const sub =
                existing ??
                (await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: urlB64ToBytes(VAPID_PUBLIC),
                }));
            const json = sub.toJSON();
            const pid = me.pid || '';
            if (!pid || !json.endpoint || !json.keys) return;
            await fetchWithTimeout(`${SCORES_API.url}/rest/v1/rpc/save_push_sub`, {
                method: 'POST',
                headers: {
                    apikey: SCORES_API.key,
                    Authorization: `Bearer ${SCORES_API.key}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    p_pid: pid,
                    p_endpoint: json.endpoint,
                    p_p256dh: json.keys.p256dh,
                    p_auth: json.keys.auth,
                }),
            });
            setRemindersOn(true);
            say('التذكير مفعّل.', 'win');
        } catch {
            /* a refused or failed subscription just means no reminders */
            setRemindersOn(false);
        }
    }, [me.pid, say]);

    // Turning the switch off drops the subscription in the browser and the row
    // in push_subs, so nothing is left to send to.
    const disableReminders = useCallback(async () => {
        try {
            const reg = await navigator.serviceWorker.ready;
            const sub = await reg.pushManager.getSubscription();
            if (sub) {
                const endpoint = sub.endpoint;
                await sub.unsubscribe();
                await fetchWithTimeout(`${SCORES_API.url}/rest/v1/rpc/drop_push_sub`, {
                    method: 'POST',
                    headers: {
                        apikey: SCORES_API.key,
                        Authorization: `Bearer ${SCORES_API.key}`,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ p_endpoint: endpoint }),
                });
            }
            setRemindersOn(false);
            say('التذكير اتقفل.', 'info');
        } catch {
            say('مش قادر أقفل التذكير دلوقتي. جرّب تاني.', 'bad');
            syncReminders();
        }
    }, [say]);

    // Whatever the browser actually holds wins over any stored state.
    const syncReminders = useCallback(async () => {
        if (!pushPossible()) return;
        try {
            const reg = await navigator.serviceWorker.ready;
            const sub = await reg.pushManager.getSubscription();
            setRemindersOn(!!sub);
        } catch {
            setRemindersOn(false);
        }
    }, []);
    useEffect(() => {
        syncReminders();
    }, [syncReminders]);

    // Saving the name from the end-screen ask.
    const saveName = useCallback(() => {
        const name = nameDraft.trim().slice(0, 40);
        if (!name) return;
        const next = { ...me, name, pending: undefined };
        writeProfile(next);
        if (!TEST_MODE && me.pid && name !== me.name) pushName(me.pid, name).catch(() => undefined);
        flushPending(name);
    }, [nameDraft, me, writeProfile, flushPending]);

    // The one-time name ask, before the first round. Skipping still counts as asked.
    // Closing without saving drops whatever was typed: the fields go back to
    // what is actually stored, so a discarded edit never looks saved.
    const syncDrafts = useCallback((name: string, college: string) => {
        setNameDraft(name);
        setCollegeDraft(college);
        collegeTouched.current = false;
    }, []);
    const closeModal = useCallback(() => {
        syncDrafts(me.name || '', me.college || '');
        setModal(null);
    }, [me.name, me.college, syncDrafts]);

    const closeName = useCallback(
        (skip: boolean) => {
            const name = nameDraft.trim().slice(0, 40);
            if (!skip && name) {
                const college = collegeToSave();
                const next = { ...me, name, college, pending: undefined };
                writeProfile(next);
                if (!TEST_MODE && me.pid) {
                    const pushes: Promise<unknown>[] = [];
                    if (name !== me.name) pushes.push(pushName(me.pid, name).catch(() => undefined));
                    if (college !== me.college) pushes.push(pushCollege(me.pid, college).catch(() => undefined));
                    pendingPush.current = pushes.length ? Promise.all(pushes).catch(() => undefined) : null;
                }
                flushPending(name);
                syncDrafts(name, college);
            } else {
                syncDrafts(me.name || '', me.college || '');
            }
            nameDismissed.current = true;
            setModal(null);
        },
        [nameDraft, collegeDraft, me, writeProfile, flushPending, syncDrafts],
    );

    // The profile is the only place a name is written now.
    const saveAccount = useCallback(() => {
        const name = nameDraft.trim().slice(0, 40);
        if (!name) return;
        const college = collegeToSave();
        writeProfile({ ...me, name, college, pending: undefined });
        if (!TEST_MODE && me.pid) {
            const pushes: Promise<unknown>[] = [];
            if (name !== me.name) pushes.push(pushName(me.pid, name).catch(() => undefined));
            if (college !== me.college) pushes.push(pushCollege(me.pid, college).catch(() => undefined));
            pendingPush.current = pushes.length ? Promise.all(pushes).catch(() => undefined) : null;
        }
        flushPending(name);
        syncDrafts(name, college);
        // A player who won without a name gets the card the first time they add one here.
        if (installWaitsForName.current && !installSeen() && !inStandalone()) {
            installWaitsForName.current = false;
            window.setTimeout(() => {
                setInstallCard(true);
                setInstallRow(false);
            }, 900);
        }
    }, [nameDraft, collegeDraft, me, writeProfile, flushPending, syncDrafts]);

    // «حذف بياناتي»: his rows on the server go, and this device forgets him.
    const wipeData = useCallback(() => {
        const pid = me.pid;
        try {
            localStorage.removeItem('klima.profile.v2');
            localStorage.removeItem('klima.progress.v2');
            localStorage.removeItem('kelma-name-asked');
            localStorage.removeItem('kelma-name-asked2');
        } catch {
            /* storage blocked */
        }
        try {
            document.cookie = `${NAME_COOKIE}=; path=/; max-age=0`;
            document.cookie = `${PID_COOKIE}=; path=/; max-age=0`;
            document.cookie = `${INTRO_COOKIE}=; path=/; max-age=0`;
        } catch {
            /* cookies blocked */
        }
        if (pid && !TEST_MODE) callBoard<unknown>('delete_my_data', { p_pid: pid }).catch(() => undefined);
        setTimeout(() => window.location.reload(), 260);
    }, [me.pid]);

    const submit = useCallback(() => {
        if (!playing || !wordLoaded) return;
        beep(SUBMIT, 'triangle', 0.10);
        const draft = draftRef.current;
        const word = normalise(draft);
        if (draft.length < WORD_LENGTH) {
            setShake((n) => n + 1);
            if (me.vib !== false) vibrate([24, 36, 24]);
            setError(`لسه ناقص ${WORD_LENGTH - draft.length} حروف. الكلمة لازم خمسة حروف.`);
            return;
        }
        // The dictionary is still downloading: hold the guess, say so once, and
        // never charge the attempt or call the word wrong.
        if (!dictReady) {
            pendingSubmit.current = true;
            setToast({ id: Date.now(), text: 'ثانية بنجهز القاموس...', tone: 'info', ms: 2500 });
            return;
        }
        if (!isAccepted(word)) {
            setShake((n) => n + 1);
            setError('الكلمة دي مش في القايمة. جرّب كلمة تانية، والحروف اللي كتبتها سايبها لك تعدّل فيها.');
            return;
        }
        setError(null);
        const next = [...guesses, draft];
        // One lesson per colour, in priority order, and only in the opening round.
        if (word !== answer && next.length <= 4) {
            const marks = scoreGuess(word, answer);
            const seen = tipsSeen();
            const colour = (['correct', 'present', 'absent'] as Mark[]).find((c) => !seen.includes(c) && marks.includes(c));
            if (colour) {
                markTipSeen(colour);
                setTip({ row: next.length - 1, index: marks.indexOf(colour), text: TIP_TEXT[colour] });
            }
        }
        draftRef.current = '';
        setDraft('');
        if (word === answer) {
            finish(true, next);
            return;
        }
        if (next.length >= MAX_GUESSES) {
            finish(false, next);
            return;
        }
        writeProgress({ ...state, date: today, guesses: next });
    }, [answer, beep, dictReady, finish, guesses, playing, writeProgress, state, today]);
    // A guess queued while the dictionary was loading runs the moment it lands.
    useEffect(() => {
        if (!dictReady || !pendingSubmit.current) return;
        pendingSubmit.current = false;
        if (draftRef.current.length >= WORD_LENGTH) submit();
    }, [dictReady, submit]);

    const typeLetter = useCallback(
        (insert: string) => {
            if (!playing) return;
            beep(TAP, 'triangle', 0.14);
            if (me.vib !== false) vibrate(8);
            if (draftRef.current.length + insert.length > WORD_LENGTH) return;
            setError(null);
            draftRef.current += insert;
            setDraft(draftRef.current);
        },
        [beep, me.vib, playing],
    );

    const newRound = useCallback(() => {
        draftRef.current = '';
        setDraft('');
        setError(null);
        setPeek(false);
        setRound((n) => n + 1);
        setTestProgress({ ...EMPTY_PROGRESS, date: today });
    }, [today]);

    const erase = useCallback(() => {
        if (!playing) return;
        beep(DELETE_TAP, 'triangle', 0.12);
        if (!draftRef.current) return;
        setError(null);
        draftRef.current = draftRef.current.slice(0, -1);
        setDraft(draftRef.current);
    }, [beep, playing]);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            if (event.key === 'Escape') {
                setModal(null);
                if (modal === 'shop') requestAnimationFrame(() => shopButton.current?.focus());
                return;
            }
            if (modal) return;
            if (event.key === 'Enter') {
                event.preventDefault();
                submit();
                return;
            }
            if (event.key === 'Backspace') {
                event.preventDefault();
                erase();
                return;
            }
            if (event.key.length !== 1) return;
            const letter = normalise(event.key);
            if (letter.length === 1 && TYPEABLE.has(letter)) {
                event.preventDefault();
                typeLetter(event.key);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [erase, modal, submit, typeLetter]);

    const shopAvailability = (item: ShopItem): string | null => {
        if (item.id === 'hint' && state.hinted) return 'اتفتح';
        if (item.id === 'double' && me.double && playing) return 'شغّال';
        if (!playing && (item.id === 'hint' || item.id === 'double')) return 'الجولة خلصت';
        if (me.coins < item.price) return 'كوينز مش كفاية';
        return null;
    };

    const buy = (item: ShopItem) => {
        if (modal === 'shop' && shopAvailability(item)) return;
        if (me.coins < item.price) {
            say('الكوينز مش كفاية.');
            return;
        }
        if (item.id === 'hint' && (!playing || state.hinted)) {
            say('التلميح متاح مرة واحدة في اليوم، ولسه بدري عليه.');
            return;
        }
        if (item.id === 'double' && me.double) {
            say('الدبل شغال بالفعل النهاردة.');
            return;
        }
        const nextProfile: Profile = { ...me, coins: me.coins - item.price };
        if (item.id === 'freeze') nextProfile.freezes = me.freezes + 1;
        if (item.id === 'double') nextProfile.double = true;
        writeProfile(nextProfile);
        if (item.id === 'hint') writeProgress({ ...state, date: today, hinted: true });
        beep([{ hz: 660, at: 0, length: 0.08 }, { hz: 880, at: 0.07, length: 0.12 }], 'sine', 0.05);
        const confirmed =
            item.id === 'hint'
                ? `تم: ${item.name} — ${item.price} كوين · فاضل ${nextProfile.coins} · أول حرف: ${answerDisplay[0]}`
                : `تم: ${item.name} — ${item.price} كوين · فاضل ${nextProfile.coins}`;
        if (modal === 'shop') setShopMessage(confirmed);
        else say(confirmed);
    };

    // The share text names the all-time leader, with their college when they picked one.
    const leaderRow = boardAll && boardAll.length ? boardAll[0] : null;
    const leaderLine = leaderRow
        ? leaderRow.college
            ? `المتصدر: ${leaderRow.name} من ${leaderRow.college}`
            : `المتصدر: ${leaderRow.name}`
        : '';

    // Every row starts with a right-to-left mark, so the squares keep the guess
    // order when the text lands in a chat or a message box.
    const shareRows = guesses
        .map(
            (guess) =>
                `\u200F${scoreGuess(guess, answer)
                    .map((mark) => (mark === 'correct' ? '🟩' : mark === 'present' ? '🟨' : '⬛'))
                    .join('')}`,
        )
        .join('\n');

    const shareText = [
        'خمنني — لعبة الكلمة العربية',
        `${today.slice(8, 10)}/${today.slice(5, 7)}`,
        shareRows,
        state.status === 'won' ? `${guesses.length}/${MAX_GUESSES} · ${me.streak} يوم ورا بعض` : `خسرت · ${MAX_GUESSES}/${MAX_GUESSES}`,
        leaderLine,
        me.golden > 0 ? `⭐ ${me.golden} من أول محاولة` : '',
        'تقدر تحلها؟',
        SHARE_LINK,
    ]
        .filter(Boolean)
        .join('\n');

    const activeStreak = me.lastWin && me.lastWin <= today && skippedDays(me.lastWin, today) <= me.freezes ? me.streak : 0;
    const dist = useMemo(() => {
        const counts = [0, 0, 0, 0, 0, 0];
        Object.values(me.history || {}).forEach((day) => {
            if (day.won && day.guesses >= 1 && day.guesses <= MAX_GUESSES) counts[day.guesses - 1] += 1;
        });
        return counts;
    }, [me.history]);
    const myFewest = useMemo(() => {
        const list = Object.values(me.history || {})
            .filter((day) => day.won)
            .map((day) => day.guesses);
        return list.length ? Math.min(...list) : 0;
    }, [me.history]);
    // Where he sits on the all-time board.
    const myAllIndex = boardAll ? boardAll.findIndex((row) => row.id === me.pid) : -1;
    const myAllRank = myAllIndex >= 0 ? myAllIndex + 1 : null;
    // The card at the top of the board must say the same thing as his row in the
    // list, so it reads the server row: by device first, then by the name shown.
    const myBoardRow =
        boardAll && boardAll.length
            ? boardAll.find((row) => row.id === me.pid) ||
              (hasName(me.name) ? boardAll.find((row) => row.name === me.name) : undefined) ||
              null
            : null;
    const myAllRank2 = myBoardRow ? boardAll!.indexOf(myBoardRow) + 1 : myAllRank;
    const myBest = (myBoardRow ? myBoardRow.best_streak : 0) || me.best || 0;
    const myLevel = useMemo(() => levelOfXp(xpOf(me.history)), [me.history]);

    // «حسابي» always has a way to install the game, and it says so plainly once
    // it is already on the home screen.
    useEffect(() => {
        const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(display-mode: standalone)') : null;
        const check = () => {
            const standalone = Boolean(mq && mq.matches) || (navigator as unknown as { standalone?: boolean }).standalone === true;
            setInstalled(standalone);
        };
        check();
        mq?.addEventListener?.('change', check);
        return () => mq?.removeEventListener?.('change', check);
    }, []);

    const badges = [
        { name: 'أول كلمة', detail: 'حل أول كلمة', done: me.solved >= 1 },
        { name: '٣ أيام', detail: 'سلسلة ٣ أيام', done: activeStreak >= 3 },
        { name: 'أسبوع كامل', detail: 'سلسلة ٧ أيام', done: activeStreak >= 7 },
        { name: 'من أول محاولة', detail: 'حل من أول محاولة', done: me.golden >= 1 },
        { name: '١٠ من أول محاولة', detail: 'عشر مرات من أول محاولة', done: me.golden >= 10 },
    ];

    const gridRows = Array.from({ length: MAX_GUESSES }, (_, index) => {
        if (index < guesses.length) return { guess: guesses[index], marks: scoreGuess(guesses[index], answer) };
        if (index === guesses.length && playing) return { guess: draft, marks: undefined };
        return { guess: '', marks: undefined };
    });

    const keyButton = (label: string) => {
        const mark = letterMarks[normalise(label)];
        return (
            <button
                key={label}
                type="button"
                className={`wg-key${mark ? ` is-${mark}` : ''}`}
                onClick={() => typeLetter(label)}
                aria-label={label}
            >
                {label}
            </button>
        );
    };

    // What the player has pinned down so far: greens by place, yellows unordered.
    const known = useMemo(() => {
        const green: string[] = new Array(WORD_LENGTH).fill('');
        const yellow: string[] = [];
        for (const row of gridRows) {
            if (!row.marks) continue;
            row.marks.forEach((mark, i) => {
                const letter = row.guess[i];
                if (!letter || letter === ' ') return;
                if (mark === 'correct') green[i] = letter;
                else if (mark === 'present' && !yellow.includes(letter)) yellow.push(letter);
            });
        }
        return { green, yellows: yellow.filter((letter) => !green.includes(letter)) };
    }, [gridRows]);
    const knownEmpty = !known.green.some(Boolean) && known.yellows.length === 0;
    // The words around the strip belong to the first round only.
    const knownLabels = tipsSeen().length < 3;

    const showEnd = state.status !== 'playing' && !peek && !reveal;

    const askName = () => {
        if (me.name || readCookie(NAME_COOKIE) || nameDismissed.current) return;
        setModal((current) => current ?? 'name');
    };

    // Last chance to get a name on the board: once, on the end screen of a finished round.
    useEffect(() => {
        if (!showEnd || me.name || askedOnEnd.current) return;
        askedOnEnd.current = true;
        const timer = window.setTimeout(() => setModal((current) => current ?? 'name'), 700);
        return () => window.clearTimeout(timer);
    }, [showEnd, me.name]);
    const modalTitle =
        modal === 'account'
            ? 'حسابي'
            : modal === 'name'
            ? 'أهلاً بيك'
            : modal === 'help'
            ? 'طريقة اللعب'
            : modal === 'intro'
            ? 'طريقة اللعب'
            : modal === 'stats'
              ? 'إحصائياتك'
              : modal === 'board'
                ? 'المتصدرين'
                : modal === 'install'
                ? 'ثبت اللعبة'
                : modal === 'hint'
                  ? 'تلميح'
                  : 'إعدادات';

    return (
        <FileCard lang="ar" dir="rtl">
            <div className="wg">
                {confetti > 0 ? <Confetti key={confetti} /> : null}
                <>
                <div className="wg-icons">
                    <button type="button" className="wg-icon" onClick={() => setModal('board')} aria-label="الترتيب">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M8 4h8v4.5a4 4 0 0 1-8 0V4Z" />
                            <path d="M8 5.5H5.5a2.5 2.5 0 0 0 2.5 4" />
                            <path d="M16 5.5h2.5a2.5 2.5 0 0 1-2.5 4" />
                            <path d="M12 12.5V16" />
                            <path d="M8.5 19.5h7" />
                            <path d="M9.5 16h5l.7 3.5h-6.4L9.5 16Z" />
                        </svg>
                        <span>ترتيب</span>
                    </button>
                    <button type="button" className="wg-icon" onClick={() => setModal('hint')} aria-label="تلميح">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M9 18h6" />
                            <path d="M10 21h4" />
                            <path d="M12 3a6 6 0 0 0-3.4 10.9V16h6.8v-2.1A6 6 0 0 0 12 3z" />
                        </svg>
                        <span>تلميح</span>
                    </button>
                    <button type="button" className="wg-icon" onClick={() => setModal('help')} aria-label="طريقة اللعب">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="9" />
                            <path d="M9.6 9.2a2.5 2.5 0 1 1 3.3 2.4c-.7.3-1.1.9-1.1 1.6v.4" />
                            <circle cx="11.8" cy="16.6" r="1" fill="currentColor" stroke="none" />
                        </svg>
                        <span>طريقة اللعب</span>
                    </button>
                    <button type="button" ref={shopButton} className="wg-icon" aria-label="المتجر" onClick={() => {
                        setShopMessage('');
                        setModal('shop');
                    }}>
                        <ShopIcon name="shop" size={22} />
                        <span>متجر</span>
                    </button>
                    <button type="button" className="wg-icon" onClick={() => setModal('account')} aria-label="حسابي">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="8" r="3.6" />
                            <path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" />
                        </svg>
                        <span>حسابي</span>
                    </button>
                </div>

                <div className="wg-hud">
                    <span className="wg-hud-fire" aria-label={`سلسلة ${activeStreak}`}>
                        <FireScore streak={activeStreak} scale={0.9} numPx={17} />
                    </span>
                    <button
                        type="button"
                        className="wg-coins-btn"
                        onClick={() => {
                            setShopMessage('');
                            setModal('shop');
                        }}
                        aria-label={`${me.coins} كوين`}
                    >
                        <svg
                            className="wg-coin-glyph"
                            width="18"
                            height="18"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            aria-hidden="true"
                        >
                            <circle cx="12" cy="12" r="8.4" />
                            <circle cx="12" cy="12" r="4.1" />
                        </svg>
                        <bdi>{me.coins}</bdi>
                    </button>
                </div>

                {showEnd ? (
                    <div className={`wg-end is-${state.status}`}>
                        <h2 className="wg-end-title">
                            <span className="wg-end-mark" aria-hidden="true">
                                {state.status === 'won' ? (
                                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M4 12.5 9.5 18 20 6.5" />
                                    </svg>
                                ) : (
                                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M6 6l12 12M18 6 6 18" />
                                    </svg>
                                )}
                            </span>
                            {state.status === 'won' ? 'كسبت' : 'انتهت'}
                        </h2>
                        <p className="wg-end-answer">
                            الإجابة: <b>{answerDisplay}</b>
                        </p>
                        <div className="wg-end-nums">
                            <div>
                                <b className="wg-end-lvl"><LevelBadge level={myLevel} /></b>
                                <em>المستوى</em>
                            </div>
                            <div>
                                <b>{guesses.length}</b>
                                <em>محاولات</em>
                            </div>
                            <div>
                                <b>{activeStreak}</b>
                                <em>سلسلة</em>
                            </div>
                            <div>
                                <b>{me.best || 0}</b>
                                <em>أطول سلسلة</em>
                            </div>
                        </div>
                        <p className="wg-end-cap">توزيع محاولاتك</p>
                        <div className="wg-chart" aria-label="توزيع المحاولات">
                            {dist.map((count, index) => (
                                <div className="wg-chart-col" key={index}>
                                    <span className="wg-chart-count">{count || ''}</span>
                                    <span
                                        className="wg-chart-bar"
                                        style={{
                                            height: `calc(${(count / Math.max(1, ...dist)).toFixed(3)} * var(--wg-bar-max, 40px) + 4px)`,
                                        }}
                                    />
                                    <span className="wg-chart-lab">{index + 1}</span>
                                </div>
                            ))}
                        </div>

                        <div className="wg-end-actions">
                            <CopyButton text={shareText} label="شارك نتيجتك" />
                            <button type="button" className="wg-end-secondary" onClick={() => setPeek(true)}>
                                شوف حلّك
                            </button>
                            <button type="button" className="wg-end-secondary" onClick={() => setModal('board')}>
                                شوف ترتيب
                            </button>
                            {TEST_MODE ? (
                                <button type="button" className="wg-end-secondary" onClick={newRound}>
                                    جولة جديدة
                                </button>
                            ) : null}
                        </div>
                        {installRow ? <InstallTip onOpen={openInstall} onDismiss={() => setInstallRow(false)} /> : null}
                        <p className="wg-end-next">
                            الكلمة الجاية مع الفجر · باقي <bdi>{clockText(secondsLeft)}</bdi>
                        </p>
                    </div>
                ) : (
                    <>
                        {wordState === 'loading' ? (
                            <p className="wg-grid-head">بجيب كلمة النهاردة…</p>
                        ) : wordState === 'error' ? (
                            <p className="wg-grid-head is-off" aria-hidden="true">
                                خمّن كلمة النهاردة 😉
                            </p>
                        ) : (
                            <p className="wg-grid-head">خمّن كلمة النهاردة 😉</p>
                        )}
                        {firstHint ? <p className="wg-first-hint">اكتب أي كلمة من ٥ حروف واضغط تحقق</p> : null}
                        <div className={`wg-play${wordState === 'error' ? ' is-locked' : ''}`}>
                        <div className="wg-grid" aria-label="شبكة المحاولات">
                            {gridRows.map((row, index) => {
                                const isWinRow = index === guesses.length - 1 && state.status === 'won';
                                const isDraftRow = index === guesses.length && playing;
                                return (
                                    <div
                                        key={isDraftRow ? `draft-${shake}` : index}
                                        className={isWinRow ? 'wg-win' : isDraftRow && shake ? 'wg-shake' : undefined}
                                    >
                                        <Tiles
                                            guess={row.guess}
                                            marks={row.marks}
                                            tip={tip && tip.row === index ? { index: tip.index, text: tip.text, onClose: () => setTip(null) } : undefined}
                                        />
                                    </div>
                                );
                            })}
                        </div>

                        {playing && !knownEmpty ? (
                            <div className="wg-known">
                                {knownLabels ? (
                                    <div className="wg-known-head">
                                        <span>اللي عرفته</span>
                                        <span className="wg-known-sub">من محاولاتك</span>
                                    </div>
                                ) : null}
                                <div className="wg-known-line">
                                    {known.green.map((letter, index) =>
                                        letter ? (
                                            <span key={index} className="wg-known-t is-c">{letter}</span>
                                        ) : (
                                            <span key={index} className="wg-known-t is-e" aria-hidden="true" />
                                        ),
                                    )}
                                </div>
                                {knownLabels ? <p className="wg-known-lab">أخضر: في مكانه الصح</p> : null}
                                {known.yellows.length ? (
                                    <div className="wg-known-line">
                                        {known.yellows.map((letter, index) => (
                                            <span key={index} className="wg-known-t is-p">{letter}</span>
                                        ))}
                                    </div>
                                ) : null}
                                {knownLabels && known.yellows.length ? (
                                    <p className="wg-known-lab">أصفر: في الكلمة بس مش في مكانه</p>
                                ) : null}
                            </div>
                        ) : null}

                        {(playing || reveal) && (reveal || (wordLoaded && !firstHint)) ? (
                            <p className={`wg-answer-peek${reveal ? ' is-open' : ''}`} aria-hidden="true">
                                <span className="wg-answer-blur">الإجابة: {answerDisplay}</span>
                            </p>
                        ) : null}

                        {error ? (
                            <p className="wg-error" role="alert">
                                {error}
                            </p>
                        ) : null}

                        {state.hinted && playing ? (
                            <p className="wg-hint">
                                أول حرف: <bdi>{answerDisplay[0]}</bdi>
                            </p>
                        ) : null}

                        {playing || reveal ? (
                            <div className="wg-keys" dir="ltr">
                                {RAW_ROWS.map((row, rowIndex) => (
                                    <div className={`wg-keyrow${rowIndex === RAW_ROWS.length - 1 ? ' is-last' : ''}`} key={`row-${rowIndex}`}>
                                        {rowIndex === RAW_ROWS.length - 1 ? (
                                            <button
                                                type="button"
                                                className="wg-key is-action is-wide"
                                                onClick={submit}
                                                disabled={!wordLoaded}
                                            >
                                                تحقق
                                            </button>
                                        ) : null}
                                        {row.map(keyButton)}
                                        {rowIndex === RAW_ROWS.length - 1 ? (
                                            <button type="button" className="wg-key is-action" onClick={erase} aria-label="مسح حرف">
                                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 6h13v12H8l-6-6 6-6Z"/><path d="m12 9 6 6m0-6-6 6"/></svg>
                                            </button>
                                        ) : null}
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <button type="button" className="wg-pill" onClick={() => setPeek(false)}>
                                رجّع النتيجة
                            </button>
                        )}
                        {wordState === 'error' ? (
                            <div className="wg-lock" role="status">
                                <p className="wg-lock-msg">في عطل فني بسيط</p>
                                <button
                                    type="button"
                                    className="wg-lock-btn"
                                    onClick={() => {
                                        wordFails.current = 0;
                                        setWordTry((n) => n + 1);
                                    }}
                                >
                                    حاول تاني
                                </button>
                            </div>
                        ) : null}
                        </div>
                    </>
                )}

                {modal === 'help' || modal === 'intro' ? (
                    <VideoOverlay
                        onClose={() => {
                            setModal(null);
                            window.setTimeout(() => askName(), 300);
                        }}
                    />
                ) : null}

                {pushCard ? (
                    <>
                        <div
                            className="wg-pinv-scrim"
                            onClick={closePushCard}
                            aria-hidden="true"
                        />
                        <div className="wg-pinv is-center" role="dialog" aria-label="تذكير كلمة النهاردة">
                            <div className="wg-pinv-top">
                                <img className="wg-pinv-icon" src="icon-192.png" alt="" width="44" height="44" />
                                <div className="wg-pinv-text">
                                    <p className="wg-pinv-title">نفكّرك بكلمة النهاردة؟</p>
                                    <p className="wg-pinv-sub">إشعار واحد بالليل لو لسه مالعبتش. مش أكتر.</p>
                                </div>
                                <button
                                    type="button"
                                    className="wg-pinv-x"
                                    aria-label="إغلاق"
                                    onClick={closePushCard}
                                >
                                    ×
                                </button>
                            </div>
                            <button type="button" className="wg-pinv-cta" onClick={enableReminders}>
                                فعّل التذكير
                            </button>
                        </div>
                    </>
                ) : null}

                {installCard ? (
                    <>
                    <div
                        className="wg-pinv-scrim"
                        onClick={() => {
                            setInstallCard(false);
                            markInstallSeen();
                            if (pushAfterInstall.current) {
                                pushAfterInstall.current = false;
                                window.setTimeout(() => showPushCard(), 600);
                            }
                        }}
                        aria-hidden="true"
                    />
                    <div className="wg-pinv" role="dialog" aria-label="تثبيت اللعبة">
                        <div className="wg-pinv-top">
                            <img className="wg-pinv-icon" src="icon-192.png" alt="" width="44" height="44" />
                            <div className="wg-pinv-text">
                                <p className="wg-pinv-title">ثبّت «خمنني»</p>
                                <p className="wg-pinv-sub">كلمة النهاردة توصلك كل يوم من غير ما تفتح المتصفح.</p>
                            </div>
                            <button
                                type="button"
                                className="wg-pinv-x"
                                aria-label="إغلاق"
                                onClick={() => {
                                    setInstallCard(false);
                                    markInstallSeen();
                                    if (pushAfterInstall.current) {
                                        pushAfterInstall.current = false;
                                        window.setTimeout(() => showPushCard(), 600);
                                    }
                                }}
                            >
                                ×
                            </button>
                        </div>
                        {installEvt ? (
                            <button
                                type="button"
                                className="wg-pinv-cta"
                                onClick={async () => {
                                    const evt = installEvt;
                                    setInstallCard(false);
                                    markInstallSeen();
                                    try {
                                        await evt.prompt();
                                        await evt.userChoice;
                                    } catch {
                                        /* the browser may refuse; nothing else to do */
                                    }
                                }}
                            >
                                تثبيت اللعبة
                            </button>
                        ) : (
                            <ol className="wg-pinv-steps">
                                <li>
                                    <span>دوس على زرار المشاركة في سفاري</span>
                                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M12 3v12" />
                                        <path d="m8 7 4-4 4 4" />
                                        <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
                                    </svg>
                                </li>
                                <li>اختار «إضافة إلى الشاشة الرئيسية»</li>
                            </ol>
                        )}
                    </div>
                    </>
                ) : null}

                {toast ? (
                    <div className={`wg-toast is-${toast.tone}`} role="status" key={toast.id}>
                        {toast.text}
                    </div>
                ) : null}

                {dictFailed && !dictReady ? (
                    <div className="wg-toast is-bad" role="status">
                        مش قادر أحمّل قايمة الكلمات.
                        <button
                            type="button"
                            className="wg-retry"
                            onClick={() => {
                                setDictFailed(false);
                                setDictTry((n) => n + 1);
                            }}
                        >
                            جرّب تاني
                        </button>
                    </div>
                ) : null}

                {modal && modal !== 'shop' && modal !== 'help' && modal !== 'intro' ? (
                    <ModalCard panel={modal} title={modalTitle} big={modal === 'help' || modal === 'intro'} onClose={() => (modal === 'name' ? closeName(true) : closeModal())}>
                        {modal === 'name' ? (
                            <>
                                <p className="wg-modal-p">
                                    اكتب اسمك يبان في لوحة الشرف — لو مكتبتش اسم، مش هتظهر فيها. تقدر تغيّره بعدين من
                                    اللوحة.
                                </p>
                                <div className="wg-name-row">
                                    <input
                                        value={nameDraft}
                                        maxLength={40}
                                        placeholder="اكتب اسمك"
                                        aria-label="اسمك"
                                        onChange={(event) => setNameDraft(event.target.value)}
                                    />
                                </div>
                                <CollegePicker
                                            value={collegeDraft}
                                            onPick={(next) => {
                                                collegeTouched.current = true;
                                                setCollegeDraft(next);
                                            }}
                                        />
                                <button type="button" className="wg-name-skip" onClick={() => closeName(true)}>
                                    بعدين
                                </button>
                                <button
                                    type="button"
                                    className="wg-name-save is-block"
                                    onClick={() => closeName(false)}
                                    disabled={!nameDraft.trim()}
                                >
                                    احفظ
                                </button>
                            </>
                        ) : null}

                        {modal === 'install' ? <InstallGuide /> : null}

                        {modal === 'board' ? (
                            <>
                                <p className="wg-modal-note wg-lb-rule">الترتيب بأطول سلسلة، ولو اتساووا الأعلى مستوى</p>
                                <div className="wg-lb-me">
                                    <span className="wg-lb-rank">{myAllRank2 === null ? '—' : myAllRank2}</span>
                                    <span className="wg-lb-who">
                                        <b>
                                            <LevelBadge level={myBoardRow?.level ?? myLevel} />
                                            <span className="wg-lb-txt" title={myBoardRow?.name || me.name || ''}>
                                            {myBoardRow?.name
                                                ? myBoardRow.name
                                                : hasName(me.name)
                                                  ? me.name
                                                  : 'من غير اسم'}
                                            </span>
                                        </b>
                                        <em style={{ color: fireColor(myBest) }}>{fireTitle(myBest)}</em>
                                    </span>
                                    <FireScore streak={myBest} scale={0.8} />
                                </div>
                                <p className="wg-lb-me-foot">{myAllRank2 === null ? 'لسه بره العشرة' : 'مركزك في العشرة'}</p>

                                <div className="wg-lb-tabs" role="tablist">
                                    <button
                                        type="button"
                                        role="tab"
                                        aria-selected={lbTab === 'all'}
                                        className={lbTab === 'all' ? 'is-on' : ''}
                                        onClick={() => setLbTab('all')}
                                    >
                                        الكل
                                    </button>
                                    <button
                                        type="button"
                                        role="tab"
                                        aria-selected={lbTab === 'colleges'}
                                        className={lbTab === 'colleges' ? 'is-on' : ''}
                                        onClick={() => setLbTab('colleges')}
                                    >
                                        الكليات
                                    </button>
                                </div>
                                {me.name ? null : (
                                    <button type="button" className="wg-lb-noname" onClick={() => setModal('account')}>
                                        اسمك مش مكتوب، فمش ظاهر في اللوحة — اكتبه من «حسابي»
                                    </button>
                                )}
                                {lbTab === 'colleges' ? (
                                    boardColleges === null ? (
                                        <p className="wg-modal-note">بجيب ترتيب الكليات…</p>
                                    ) : boardColleges.length === 0 ? (
                                        <p className="wg-modal-note">لسه محدش كتب كليته النهاردة.</p>
                                    ) : (
                                        <ol className="wg-lb wg-lb-colleges">
                                            {boardColleges.map((row, index) => (
                                                <li
                                                    key={row.college}
                                                    className={index < 3 ? `is-top is-top-${index + 1}` : undefined}
                                                >
                                                    <span className="wg-lb-rank">{index + 1}</span>
                                                    <span className="wg-lb-who">
                                                        <b>{row.college}</b>
                                                        <em>{row.players} لاعب</em>
                                                    </span>
                                                    <span className="wg-lb-guess">{row.points}</span>
                                                </li>
                                            ))}
                                        </ol>
                                    )
                                ) : !SCORES_API.url ? (
                                    <p className="wg-modal-note">الليدربورد العالمي لسه مش موصول بقاعدة بيانات.</p>
                                ) : lbError ? (
                                    <p className="wg-modal-note">مش قادر أجيب النتايج ({lbError}).</p>
                                ) : boardAll === null ? (
                                    <p className="wg-modal-note">بجيب النتايج…</p>
                                ) : boardAll.length === 0 ? (
                                    <p className="wg-modal-note">لسه محدش سجّل نتيجة.</p>
                                ) : (
                                    <ol className="wg-lb">
                                        {boardAll.map((row, index) => (
                                            <li key={row.id} className={row.id === me.pid ? 'is-me' : undefined}>
                                                <span className="wg-lb-rank">{index + 1}</span>
                                                <span className="wg-lb-who">
                                                    <b>
                                                        <LevelBadge level={row.level ?? 1} />
                                                        <span className="wg-lb-txt" title={row.name}>{row.name}</span>
                                                    </b>
                                                    {row.college ? <span className="wg-lb-college">{row.college}</span> : null}
                                                    <em>
                                                        أطول سلسلة {row.best_streak} · الحالية {row.now_streak ?? 0}
                                                    </em>
                                                </span>
                                                <FireScore streak={row.best_streak} scale={0.55} />
                                            </li>
                                        ))}
                                    </ol>
                                )}
                                {lbTab === 'all' && boardToday && boardToday.length ? (
                                    <>
                                        <p className="wg-modal-sub">النهاردة</p>
                                        <ol className="wg-lb wg-lb-today">
                                            {boardToday.map((row) => (
                                                <li key={row.id} className={row.is_me ? 'is-me' : undefined}>
                                                    <span className="wg-lb-rank">{row.pos}</span>
                                                    <span className="wg-lb-who">
                                                        <b><span className="wg-lb-txt" title={row.name}>{row.is_me ? 'إنت' : row.name}</span></b>
                                                        {row.college ? <span className="wg-lb-college">{row.college}</span> : null}
                                                        <em>{row.secs ? `${row.secs}ث` : 'من غير وقت'}</em>
                                                    </span>
                                                </li>
                                            ))}
                                        </ol>
                                    </>
                                ) : null}
                                <p className="wg-modal-note">
                                    {lbTab === 'colleges'
                                        ? 'النقط: كل فوز بيدي ٧ ناقص عدد المحاولات.'
                                        : 'النتايج بتتسجل على السيرفر.'}
                                </p>
                                {adminUnlocked ? (
                                    <p className="wg-lb-count">
                                        النهاردة: {counter ? counter.entered : '…'} لعبوا ·{' '}
                                        {namedCount === null ? '…' : namedCount} أسماء على اللوحة
                                    </p>
                                ) : adminAsk ? (
                                    <>
                                        <div className="wg-lb-code">
                                            <input
                                                type="password"
                                                inputMode="numeric"
                                                value={adminTry}
                                                onChange={(event) => {
                                                    setAdminTry(event.target.value);
                                                    setAdminState('idle');
                                                }}
                                                placeholder="كود الأدمن"
                                                aria-label="كود الأدمن"
                                            />
                                            <button
                                                type="button"
                                                onClick={unlockAdmin}
                                                disabled={!adminTry.trim() || adminState === 'busy' || !wordLoaded}
                                            >
                                                {adminState === 'busy' ? '…' : 'تحقق'}
                                            </button>
                                        </div>
                                        {adminState === 'bad' ? <p className="wg-lb-count is-bad">الكود غلط</p> : null}
                                    </>
                                ) : (
                                    <button type="button" className="wg-lb-count is-btn" onClick={() => setAdminAsk(true)}>
                                        عدد اللاعبين
                                    </button>
                                )}
                            </>
                        ) : null}

                        {modal === 'stats' ? (
                            <>
                                <div className="wg-statgrid">
                                    <div>
                                        <b>{me.played}</b>
                                        <span>لعبت</span>
                                    </div>
                                    <div>
                                        <b>{me.solved}</b>
                                        <span>فزت</span>
                                    </div>
                                    <div>
                                        <b>{me.played ? Math.round((me.solved / me.played) * 100) : 0}%</b>
                                        <span>نسبة الفوز</span>
                                    </div>
                                    <div>
                                        <b>{activeStreak}</b>
                                        <span>سلسلة</span>
                                    </div>
                                    <div>
                                        <b>{me.golden}</b>
                                        <span>من أول محاولة</span>
                                    </div>
                                    <div>
                                        <b>{me.coins}</b>
                                        <span>كوينز</span>
                                    </div>
                                </div>
                                {PUBLIC_STATS && counter ? (
                                    <p className="wg-modal-note">
                                        النهاردة: {counter.entered} لاعب دخلوا، {counter.solved} حلّوها.
                                    </p>
                                ) : null}

                                <p className="wg-modal-sub">الشارات</p>
                                <div className="wg-badges">
                                    {badges.map((badge) => (
                                        <div key={badge.name} className={`wg-badge${badge.done ? ' is-done' : ''}`}>
                                            <span className="wg-badge-icon" aria-hidden="true">
                                                <BadgeIcon name={badge.name} off={!badge.done} />
                                            </span>
                                            <span className="wg-badge-name">{badge.name}</span>
                                            <span className="wg-badge-detail">{badge.detail}</span>
                                        </div>
                                    ))}
                                </div>

                                <p className="wg-modal-sub">التقويم</p>
                                <MonthCalendar
                                    today={today}
                                    history={me.history || {}}
                                    offset={calOffset}
                                    onShift={setCalOffset}
                                />

                                <button type="button" className="wg-toggle" onClick={() => setAdminOpen(true)}>
                                    لوحة الأدمن
                                </button>

                                <p className="wg-modal-sub">الشارات</p>
                                <div className="wg-badges">
                                    {badges.map((badge) => (
                                        <div key={badge.name} className={`wg-badge${badge.done ? ' is-done' : ''}`}>
                                            <span className="wg-badge-icon" aria-hidden="true">
                                                <BadgeIcon name={badge.name} off={!badge.done} />
                                            </span>
                                            <span className="wg-badge-name">{badge.name}</span>
                                            <span className="wg-badge-detail">{badge.detail}</span>
                                        </div>
                                    ))}
                                </div>

                            </>
                        ) : null}

                        {modal === 'hint' ? (
                            <>
                                <p className="wg-modal-p">
                                    التلميح بيفتح أول حرف من كلمة النهاردة، وبيتاخد مرة واحدة في اليوم.
                                </p>
                                {state.hinted ? (
                                    <p className="wg-modal-p">
                                        أول حرف هو <b>{answerDisplay[0]}</b>.
                                    </p>
                                ) : (
                                    <button
                                        type="button"
                                        className="wg-toggle"
                                        onClick={() => buy(SHOP.find((item) => item.id === 'hint')!)}
                                        disabled={me.coins < 60 || !playing}
                                    >
                                        افتح أول حرف بـ 60 كوين
                                    </button>
                                )}
                            </>
                        ) : null}

                        {modal === 'settings' ? (
                            <>
                                <button
                                    type="button"
                                    className="wg-toggle"
                                    onClick={() => writeProfile({ ...me, mute: !me.mute })}
                                    aria-pressed={Boolean(me.mute)}
                                >
                                    {me.mute ? 'الصوت مكتوم — دوس تشغّله' : 'الصوت شغال — دوس تكتمه'}
                                </button>
                                <CollegePicker
                                    value={me.college || ''}
                                    onPick={(next) => {
                                        writeProfile({ ...me, college: next });
                                        setCollegeDraft(next);
                                        if (!TEST_MODE && me.pid) pushCollege(me.pid, next).catch(() => undefined);
                                    }}
                                />
                            </>
                        ) : null}

                        {modal === 'account' ? (
                            <>
                                <p className="wg-modal-sub">اسمك وكليتك</p>
                                <div className="wg-name-row">
                                    <input
                                        value={nameDraft}
                                        maxLength={40}
                                        placeholder="اكتب اسمك"
                                        aria-label="اسمك"
                                        onChange={(event) => setNameDraft(event.target.value)}
                                    />
                                </div>
                                <button type="button" className="wg-set-row" onClick={() => setCollegeOpen((open) => !open)}>
                                    <span>كليتك</span>
                                    <b>{collegeDraft || 'مش محددة'}</b>
                                </button>
                                {collegeOpen ? (
                                    <div className="wg-college-pop">
                                        <CollegePicker value={collegeDraft} onPick={(next) => {
                                            collegeTouched.current = true;
                                            setCollegeDraft(next);
                                        }} />
                                    </div>
                                ) : null}
                                <button
                                    type="button"
                                    className="wg-name-save is-block"
                                    onClick={() => {
                                        saveAccount();
                                        setModal(null);
                                    }}
                                    disabled={!nameDraft.trim()}
                                >
                                    احفظ
                                </button>
                                <p className="wg-modal-note">الاسم والكلية بيبانوا في لوحة الشرف، وتقدر تغيّرهم في أي وقت.</p>

                                {notifyPermission !== 'unsupported' ? (
                                    <>
                                        <button
                                            type="button"
                                            className={`wg-set-row${notifyPermission === 'denied' ? ' is-locked' : ''}`}
                                            disabled={notifyPermission === 'denied'}
                                            onClick={() => {
                                                if (!pushPossible()) {
                                                    say('الإشعارات على آيفون بتشتغل بعد تثبيت اللعبة على الشاشة الرئيسية.', 'info');
                                                    return;
                                                }
                                                if (notifyPermission === 'denied') return;
                                                if (remindersOn) {
                                                    disableReminders();
                                                    return;
                                                }
                                                enableReminders();
                                            }}
                                        >
                                            <span className="wg-set-text">
                                                <span>اشعار التذكير بكلمة اليوم</span>
                                                <small className="wg-set-sub">علشان متضيعش سكورك</small>
                                            </span>
                                            <b>
                                                {notifyPermission === 'denied'
                                                    ? 'مقفول من المتصفح'
                                                    : remindersOn
                                                      ? 'مفعّل'
                                                      : 'مش مفعّل'}
                                            </b>
                                        </button>
                                        {notifyPermission === 'denied' ? (
                                            <p className="wg-modal-note">
                                                الإشعارات مقفولة من إعدادات المتصفح. افتح إعدادات الموقع في كروم، فعّل الإشعارات، وبعدها ارجع هنا.
                                            </p>
                                        ) : null}
                                    </>
                                ) : null}

                                <p className="wg-modal-sub">إحصائياتي</p>
                                <div className="wg-statgrid">
                                    <div>
                                        <b>{activeStreak}</b>
                                        <span>سلسلة حالية</span>
                                    </div>
                                    <div>
                                        <b>{me.best || 0}</b>
                                        <span>أطول سلسلة</span>
                                    </div>
                                    <div>
                                        <b>{myLevel}</b>
                                        <span>المستوى</span>
                                    </div>
                                    <div>
                                        <b>{me.solved}</b>
                                        <span>كلمات محلولة</span>
                                    </div>
                                    <div>
                                        <b>{me.coins}</b>
                                        <span>كوينز</span>
                                    </div>
                                </div>

                                <p className="wg-modal-sub">الشارات</p>
                                <div className="wg-badges">
                                    {badges.map((badge) => (
                                        <div key={badge.name} className={`wg-badge${badge.done ? ' is-done' : ''}`}>
                                            <span className="wg-badge-icon" aria-hidden="true">
                                                <BadgeIcon name={badge.name} off={!badge.done} />
                                            </span>
                                            <span className="wg-badge-name">{badge.name}</span>
                                            <span className="wg-badge-detail">{badge.detail}</span>
                                        </div>
                                    ))}
                                </div>

                                <p className="wg-modal-sub">التقويم</p>
                                <MonthCalendar
                                    today={today}
                                    history={me.history || {}}
                                    offset={calOffset}
                                    onShift={setCalOffset}
                                />

                                <p className="wg-modal-sub">الإعدادات</p>
                                <div className="wg-set-list">
                                    <button
                                        type="button"
                                        className="wg-set-row"
                                        aria-pressed={Boolean(me.mute)}
                                        onClick={() => writeProfile({ ...me, mute: !me.mute })}
                                    >
                                        <span>الصوت</span>
                                        <b>{me.mute ? 'مكتوم' : 'شغال'}</b>
                                    </button>
                                    <button
                                        type="button"
                                        className="wg-set-row"
                                        aria-pressed={me.vib !== false}
                                        onClick={() => {
                                            const next = me.vib === false;
                                            writeProfile({ ...me, vib: next });
                                            if (next) vibrate(20);
                                        }}
                                    >
                                        <span>الاهتزاز</span>
                                        <b>{me.vib === false ? 'مقفول' : 'شغال'}</b>
                                    </button>
                                </div>

                                <p className="wg-modal-sub">اللعبة على شاشتك</p>
                                {installed ? (
                                    <div className="wg-set-row is-done">
                                        <span>اللعبة متثبتة على جهازك</span>
                                        <b>تم ✓</b>
                                    </div>
                                ) : (
                                    <button
                                        type="button"
                                        className="wg-set-row"
                                        aria-expanded={installOpen}
                                        onClick={() => setInstallOpen((open) => !open)}
                                    >
                                        <span>ثبت اللعبة على شاشتك</span>
                                        <b>{installOpen ? 'إخفاء' : '٣ خطوات'}</b>
                                    </button>
                                )}
                                {!installed && installOpen ? (
                                    <div className="wg-install-inline">
                                        <InstallGuide />
                                    </div>
                                ) : null}

                                <p className="wg-modal-sub">بياناتي</p>
                                {deleteStep === 0 ? (
                                    <button type="button" className="wg-danger" onClick={() => setDeleteStep(1)}>
                                        حذف بياناتي
                                    </button>
                                ) : (
                                    <div className="wg-danger-box">
                                        <p>هيتشال اسمك ونتايجك من اللوحة، وكل تقدمك على الجهاز ده. مش هينفع ترجعهم.</p>
                                        {deleteStep === 1 ? (
                                            <button type="button" className="wg-danger" onClick={() => setDeleteStep(2)}>
                                                أيوه، احذف بياناتي
                                            </button>
                                        ) : (
                                            <button type="button" className="wg-danger is-final" onClick={wipeData}>
                                                تأكيد نهائي — امسح كل حاجة
                                            </button>
                                        )}
                                        <button type="button" className="wg-danger-cancel" onClick={() => setDeleteStep(0)}>
                                            لا، خلاص
                                        </button>
                                    </div>
                                )}
                                <button type="button" className="wg-admin-link" onClick={() => setAdminOpen(true)}>
                                    لوحة الأدمن
                                </button>
                            </>
                        ) : null}
                    </ModalCard>
                ) : null}
                </>

                {modal === 'shop' ? (
                    <div className="wg-modal is-sheet" onClick={() => setModal(null)}>
                        <div className="wg-sheet" onClick={(event) => event.stopPropagation()}>
                            <div className="wg-sheet-top">
                                <b>المتجر</b>
                                <span className="wg-sheet-balance">
                                    <bdi>{me.coins}</bdi> كوين
                                </span>
                                <button type="button" className="wg-icon" aria-label="إغلاق المتجر" onClick={() => setModal(null)}>
                                    ✕
                                </button>
                            </div>
                            {SHOP.map((item) => {
                                const unavailable = shopAvailability(item);
                                const note =
                                    item.id === 'freeze'
                                        ? `عندك ${me.freezes}`
                                        : item.id === 'hint' && state.hinted
                                          ? `أول حرف: ${answerDisplay[0]}`
                                          : item.detail;
                                return (
                                    <div className="wg-sheet-row" key={item.id}>
                                        <span className="wg-sheet-art">
                                            <ShopIcon name={item.id} size={20} />
                                        </span>
                                        <span className="wg-sheet-txt">
                                            <b>{item.name}</b>
                                            <small>{note}</small>
                                        </span>
                                        <button
                                            type="button"
                                            className="wg-sheet-buy"
                                            disabled={Boolean(unavailable)}
                                            onClick={() => buy(item)}
                                        >
                                            {unavailable ?? `${item.price} كوين`}
                                        </button>
                                    </div>
                                );
                            })}
                            {shopMessage ? (
                                <p className="wg-receipt" role="status">
                                    {shopMessage}
                                </p>
                            ) : null}
                        </div>
                    </div>
                ) : null}

                {adminOpen ? (
                    <ModalCard title="لوحة الأدمن" onClose={() => setAdminOpen(false)}>
                        <p className="wg-modal-note">
                            الكود بيتأكد في قاعدة البيانات مش في الصفحة. من غير قاعدة بيانات متوصلة اللوحة مش هتشتغل.
                        </p>
                        <label className="wg-lb-name">
                            <span>الكود</span>
                            <input
                                type="password"
                                value={adminCode}
                                onChange={(event) => setAdminCode(event.target.value)}
                                placeholder="••••••"
                            />
                        </label>
                        <p className="wg-modal-note">
                            النهاردة ({today}):{' '}
                            {!adminUnlocked
                                ? 'ادخل الكود الأول'
                                : counter
                                  ? `${counter.entered} دخلوا · ${counter.solved} حلّوها`
                                  : 'الأرقام مش متاحة'}
                        </p>
                        <label className="wg-lb-name">
                            <span>كلمة اليوم</span>
                            <input
                                value={adminWord}
                                maxLength={5}
                                onChange={(event) => setAdminWord(event.target.value)}
                                placeholder="خمسة حروف"
                            />
                        </label>
                        <button
                            type="button"
                            className="wg-toggle"
                            onClick={async () => {
                                setAdminMsg('بجرّب…');
                                const out = await adminSetWord(adminCode, today, adminWord.trim());
                                setAdminMsg(out.message);
                                if (out.ok) {
                                    setWordOverride(adminWord.trim());
                                    setAdminUnlocked(true);
                                    try {
                                        localStorage.setItem('kelma.admin.v1', '1');
                                    } catch {
                                        /* storage blocked */
                                    }
                                }
                            }}
                        >
                            احفظ كلمة اليوم
                        </button>
                        {adminMsg ? (
                            <p className="wg-modal-note" role="status">
                                {adminMsg}
                            </p>
                        ) : null}
                    </ModalCard>
                ) : null}
            </div>
        </FileCard>
    );
    }

// Standalone replacements for the three helpers the game imports from the hosted
// File runtime. The game code itself is unchanged: the build aliases
// "@instinct/files" to this file.
import React, { useCallback, useEffect, useRef, useState } from 'react';

export function FileRouter({ children }: { children: React.ReactNode }) {
    return <>{children}</>;
}

export function FileCard({
    children,
    lang,
    dir,
}: {
    children: React.ReactNode;
    lang?: string;
    dir?: 'rtl' | 'ltr';
}) {
    return (
        <div className="file-card" lang={lang} dir={dir}>
            {children}
        </div>
    );
}

type Saved = { ready: boolean; message: string };

export function useLocalState<T>(key: string, initial: T): [T, (next: T) => void, Saved] {
    const [value, setValue] = useState<T>(() => {
        try {
            const raw = localStorage.getItem(key);
            return raw === null ? initial : (JSON.parse(raw) as T);
        } catch {
            return initial;
        }
    });
    const [saved, setSaved] = useState<Saved>({ ready: true, message: '' });

    const write = useCallback(
        (next: T) => {
            setValue(next);
            try {
                localStorage.setItem(key, JSON.stringify(next));
                setSaved({ ready: true, message: '' });
            } catch {
                setSaved({ ready: false, message: 'مش قادر أحفظ على الجهاز ده.' });
            }
        },
        [key],
    );

    return [value, write, saved];
}

export function CopyButton({ text, label }: { text: string; label: string }) {
    const [done, setDone] = useState(false);
    const timer = useRef<number | null>(null);

    useEffect(() => () => {
        if (timer.current) window.clearTimeout(timer.current);
    }, []);

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            const area = document.createElement('textarea');
            area.value = text;
            document.body.appendChild(area);
            area.select();
            document.execCommand('copy');
            document.body.removeChild(area);
        }
        setDone(true);
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setDone(false), 2000);
    };

    return (
        <button type="button" onClick={() => void copy()}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {done ? 'اتنسخت' : label}
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="9" y="9" width="11" height="11" rx="2" />
                    <path d="M5 15V6a2 2 0 0 1 2-2h9" />
                </svg>
            </span>
        </button>
    );
}

import { PACK_1 } from './pack1';
import { PACK_2 } from './pack2';
import { PACK_3 } from './pack3';
import { PACK_4 } from './pack4';

// The guess dictionary, published on window so the app picks it up whenever
// this script finishes loading.
(window as any).__KELMA_PACK__ = [PACK_1, PACK_2, PACK_3, PACK_4].join(' ');

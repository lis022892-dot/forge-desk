// Render build/icon.svg -> build/icon.png (512x512) for electron-builder.
// The PNG is generated in CI because the repo only carries text sources.
import { readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const svg = readFileSync(new URL('../build/icon.svg', import.meta.url), 'utf8');
const png = new Resvg(svg, { fitTo: { mode: 'width', value: 512 } }).render().asPng();
writeFileSync(new URL('../build/icon.png', import.meta.url), png);
console.log('build/icon.png written', png.length, 'bytes');

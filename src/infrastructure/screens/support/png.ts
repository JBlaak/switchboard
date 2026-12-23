/**
 * Reads the PNGs Chrome makes (8 bits a channel, RGB or RGBA, not
 * interlaced) into the raw RGBA `pixelmatch` compares.
 */
import {inflateSync} from 'node:zlib';

export interface RawImage {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8Array;
}

export function decodePng(file: Buffer): RawImage {
    if (file.length < 33 || file.toString('latin1', 1, 4) !== 'PNG') throw new Error('Not a PNG');
    const width = file.readUInt32BE(16);
    const height = file.readUInt32BE(20);
    const [depth, colour, , , interlace] = file.subarray(24, 29);
    const channels = colour === 6 ? 4 : colour === 2 ? 3 : 0;
    if (depth !== 8 || channels === 0 || interlace !== 0) throw new Error('Not a PNG of a kind Chrome makes');

    const chunks: Buffer[] = [];
    for (let at = 8; at + 8 <= file.length;) {
        const length = file.readUInt32BE(at);
        if (file.toString('latin1', at + 4, at + 8) === 'IDAT') chunks.push(file.subarray(at + 8, at + 8 + length));
        at += length + 12;
    }
    const raw = inflateSync(Buffer.concat(chunks));
    const stride = width * channels;
    if (raw.length < (stride + 1) * height) throw new Error('The PNG is cut short');

    const data = new Uint8Array(width * height * 4).fill(255);
    let above = new Uint8Array(stride);
    for (let y = 0; y < height; y++) {
        const start = y * (stride + 1);
        const filter = raw[start];
        const row = new Uint8Array(raw.subarray(start + 1, start + 1 + stride));
        for (let i = 0; i < stride; i++) {
            const left = i >= channels ? row[i - channels]! : 0;
            const up = above[i]!;
            const corner = i >= channels ? above[i - channels]! : 0;
            if (filter === 1) row[i]! += left;
            else if (filter === 2) row[i]! += up;
            else if (filter === 3) row[i]! += (left + up) >> 1;
            else if (filter === 4) row[i]! += paeth(left, up, corner);
        }
        for (let x = 0; x < width; x++) {
            for (let c = 0; c < channels; c++) data[(y * width + x) * 4 + c] = row[x * channels + c]!;
        }
        above = row;
    }
    return {width, height, data};
}

function paeth(left: number, up: number, corner: number): number {
    const guess = left + up - corner;
    const [toLeft, toUp, toCorner] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
    if (toLeft <= toUp && toLeft <= toCorner) return left;
    return toUp <= toCorner ? up : corner;
}

/**
 * Side-effect imports of non-code assets.
 *
 * The renderer bundle pulls xterm's stylesheet in through `import '….css'` so
 * esbuild emits it alongside the JS. TypeScript 7 rejects a side-effect import
 * it has no declaration for (TS2882), so the wildcard states that these resolve
 * to nothing type-wise — the bundler, not tsc, is what consumes them.
 *
 * No imports or exports here on purpose: an ambient module declaration is only
 * allowed at the top level of a non-module file.
 */
declare module '*.css';
/** A picture the renderer bundles (the office's painting and its slices): a data: URL. */
declare module '*.png' {
    const url: string;
    export default url;
}
declare module '*.jpg' {
    const url: string;
    export default url;
}
/** A font file the renderer bundles: esbuild's `dataurl` loader makes it a data: URL. */
declare module '*.woff2' {
    const url: string;
    export default url;
}

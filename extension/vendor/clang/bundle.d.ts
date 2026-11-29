// Types for bundle.js (from @yowasp/clang, copied here by `npm run vendor:clang`), so the code that imports it type-checks without it.
export type Tree = { [name: string]: Tree | string | Uint8Array };
export type OutputStream = (bytes: Uint8Array | null) => void;
export type RunOptions = { stdin?: ((byteLength: number) => Uint8Array | null) | null; stdout?: OutputStream | null; stderr?: OutputStream | null; decodeASCII?: boolean; fetchProgress?: (event: unknown) => void };
export type Command = (args?: string[], files?: Tree, options?: RunOptions) => Promise<Tree> | Tree | undefined;
export class Exit extends Error {
  code: number;
  files: Tree;
}
export const runClang: Command;
export const runLLVM: Command;

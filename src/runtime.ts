import { fileURLToPath } from "node:url";

export function runtimeScript(name: string) {
    return fileURLToPath(new URL(`../runtime/${name}`, import.meta.url));
}

export function sizeArgs(input: object) {
    const size = (input as { expectedSize?: number[] }).expectedSize;
    return size ? ["--expect-size", JSON.stringify(size)] : [];
}

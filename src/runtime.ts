import { fileURLToPath } from "node:url";

export function runtimeScript(name: string) {
    return fileURLToPath(new URL(`../runtime/${name}`, import.meta.url));
}

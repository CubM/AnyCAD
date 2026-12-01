import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runtimeScript } from "./runtime.ts";

type Dimension = { start: number; end: number; label: string };

function dimensions(source: string): Map<string, Dimension> {
    const declarations = /^(?<name>[a-z][a-z0-9_]*) = (?:model\.param\(["'][a-z][a-z0-9_]*["'], )?(?<value>-?\d+(?:\.\d+)?)(?:, [^\r\n#]+|\))?(?: +# (?<label>[^\r\n]+))?\r?$/dgm;
    const result = new Map<string, Dimension>();
    for (const match of source.matchAll(declarations)) {
        const { name, label } = match.groups!;
        const [start, end] = match.indices!.groups!.value!;
        result.set(name, { start, end, label: label || name.replaceAll("_", " ") });
    }
    return result;
}

export default function (pi: ExtensionAPI, cwd: string, buildWithoutSource = true, buildAfterDimensions = false) {
    const modelPath = join(cwd, "src", "model.py");
    const names = existsSync(modelPath) ? dimensions(readFileSync(modelPath, "utf8")) : new Map<string, Dimension>();
    async function buildModel(cwd: string, signal?: AbortSignal, assembly = false) {
        const command = [runtimeScript("build_model.py"), "src/model.py", "--step", "exports/model.step"];
        if (assembly) command.push("--assembly");
        const result = await pi.exec("python", command, { cwd, signal, timeout: 35000 });
        if (result.code !== 0) throw new Error((result.stderr + "\n" + result.stdout).trim());
        return result.stdout.trim();
    }
    const fields = Object.fromEntries([...names].map(([name, dimension]) => [
        name, Type.Number({ description: dimension.label })
    ]));
    if (names.size) {
    pi.registerTool({
        name: "cad_dimensions",
        label: "Set CAD dimensions",
        description: "Set all named dimensions in the existing native CAD model in millimetres."
            + (buildAfterDimensions ? " Then build, verify and export the updated model." : ""),
        parameters: Type.Object(fields, { additionalProperties: false }),
        async execute(_id, args, _signal, _update, ctx) {
            const path = join(ctx.cwd, "src", "model.py");
            let source = await readFile(path, "utf8");
            const current = [...dimensions(source)].reverse();
            if (current.length !== names.size || current.length !== Object.keys(args).length
                || current.some(([name]) => !names.has(name) || !Number.isFinite(args[name]))) {
                throw new Error("Set a number for every current dimension.");
            }
            for (const [name, { start, end }] of current) {
                source = source.slice(0, start) + String(args[name]) + source.slice(end);
            }
            await writeFile(path, source, "utf8");
            const updated = "Updated " + JSON.stringify(args);
            const verified = buildAfterDimensions ? "\n" + await buildModel(ctx.cwd, _signal) : "";
            return { content: [{ type: "text", text: updated + verified }], details: {} };
        },
    });
    }

    if (buildWithoutSource || (names.size && !buildAfterDimensions)) pi.registerTool({
        name: "cad_build",
        label: "Build and verify CAD",
        description: "Build src/model.py with cad run, inspect its live ID, and export exports/model.step. Use once after editing. Set assembly to check part interference.",
        parameters: Type.Object({ assembly: Type.Optional(Type.Boolean()) }),
        async execute(_id, args, signal, _update, ctx) {
            return { content: [{ type: "text", text: await buildModel(ctx.cwd, signal, args.assembly) }], details: {} };
        },
    });

    pi.registerTool({
        name: "cad_syntax",
        label: "Look up local CAD syntax",
        description: "Get the installed build123d signature and a concise example. Keywords include box, cylinder, fillet, extrude, slot, split, parameter, and probe.",
        parameters: Type.Object({ keywords: Type.Array(Type.String(), { minItems: 1, maxItems: 5 }) }),
        async execute(_id, args, signal, _update, ctx) {
            const command = [runtimeScript("cad_help.py"), "--", ...args.keywords];
            const result = await pi.exec("python", command, { cwd: ctx.cwd, signal, timeout: 15000 });
            if (result.code !== 0) throw new Error((result.stderr + "\n" + result.stdout).trim());
            return { content: [{ type: "text", text: result.stdout.trim() }], details: {} };
        },
    });
    return ["cad_syntax", ...(names.size ? ["cad_dimensions"] : []),
            ...(buildWithoutSource || (names.size && !buildAfterDimensions) ? ["cad_build"] : [])];
}

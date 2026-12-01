import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeScript, sizeArgs } from "./runtime.ts";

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
    async function buildModel(cwd: string, signal?: AbortSignal, assembly = false, input: object = {}) {
        const command = ["-X", "utf8", runtimeScript("build_model.py"), "src/model.py", "--step", "exports/model.step", ...sizeArgs(input)];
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
            if (!existsSync(join(ctx.cwd, "src", "model.py"))) {
                throw new Error("No CAD source exists yet. Create the part with a native feature tool, or use cad_syntax followed by cad_source.");
            }
            return { content: [{ type: "text", text: await buildModel(ctx.cwd, signal, args.assembly, args) }], details: {} };
        },
    });

    if (buildWithoutSource) pi.registerTool({
        name: "cad_source",
        label: "Write and build CAD source",
        description: "After cad_syntax, provide the Python body that builds and returns the final shape at the design brief's finished size. Use bd for build123d. Assign labels with shape.label = 'name'. The tool supplies the imports, decorated function, and entry point, then builds, inspects, and exports STEP.",
        parameters: Type.Object({
            body: Type.String({ minLength: 1, description: "Statements inside the build function, ending in return of the final shape" }),
            setup: Type.Optional(Type.String({ description: "Top-level model.param declarations or other supporting code" })),
            assembly: Type.Optional(Type.Boolean()),
        }),
        async execute(_id, args, signal, _update, ctx) {
            const dir = await mkdtemp(join(tmpdir(), "anycad-source-"));
            const payload = join(dir, "source.json");
            try {
                await writeFile(payload, JSON.stringify(args), "utf8");
                const result = await pi.exec("python", ["-X", "utf8", runtimeScript("write_source.py"), payload], {
                    cwd: ctx.cwd, signal, timeout: 10000,
                });
                if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim());
            } finally {
                await rm(payload, { force: true });
                await rmdir(dir);
            }
            return { content: [{ type: "text", text: await buildModel(ctx.cwd, signal, args.assembly, args) }], details: {} };
        },
    });

    pi.registerTool({
        name: "cad_syntax",
        label: "Look up local CAD syntax",
        description: "Look up installed build123d signatures and local examples before writing CAD source or fixing an API error. Submit the operation keywords together, such as extrude, loft, revolve, or the exact API name.",
        parameters: Type.Object({ keywords: Type.Array(Type.String(), { minItems: 1, maxItems: 5 }) }),
        async execute(_id, args, signal, _update, ctx) {
            const command = ["-X", "utf8", runtimeScript("cad_help.py"), "--", ...args.keywords];
            const result = await pi.exec("python", command, { cwd: ctx.cwd, signal, timeout: 15000 });
            if (result.code !== 0) throw new Error((result.stderr + "\n" + result.stdout).trim());
            return { content: [{ type: "text", text: result.stdout.trim() }], details: {} };
        },
    });
    return ["cad_syntax", ...(names.size ? ["cad_dimensions"] : []),
            ...(buildWithoutSource ? ["cad_source"] : []),
            ...(buildWithoutSource || (names.size && !buildAfterDimensions) ? ["cad_build"] : [])];
}

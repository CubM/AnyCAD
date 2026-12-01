import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeScript } from "./runtime.ts";
import registerNativeTools from "./cad-tools.ts";
import registerFeatureTools from "./cad-construct.ts";

const mm = Type.Number();
const box = Type.Object({
    width: Type.Number({ description: "X size" }), depth: Type.Number({ description: "Y size" }),
    z0: Type.Number({ description: "Absolute Z bottom" }), z1: Type.Number({ description: "Absolute Z top" }),
});
const centers = Type.Array(mm, { minItems: 1, maxItems: 12, description: "Unique coordinates on this axis; the drill visits every X/Y combination" });
const drill = Type.Object({
    diameter: mm, counter_diameter: mm, counter_depth: mm, x_centers: centers, y_centers: centers,
});
const parameter = Type.Object({ name: Type.String(), default: mm });
const cadTools = new Set(["cad_dimensions", "cad_build", "cad_syntax", "cad_construct", "cad_solid", "cad_split_support", "cad_dovetail"]);
const fileTools = new Set(["read", "write", "edit"]);
const workflow = readFileSync(fileURLToPath(new URL("../workflow.md", import.meta.url)), "utf8");
const dimensionsOrReference = /\b(?:\d+(?:\.\d+)?\s*(?:mm|cm|inch(?:es)?|in)\b|[a-z]{2,}[-_]\d+|datasheet|drawing|model number)|[@][^\s]+/i;

function cadRequest(text: string) {
    return /\b(?:cad|build123d|cadquery|freecad|dovetail|stp file|step (?:file|export)|3d (?:model|print))\b|\.(?:step|stp|stl|dxf)\b/i.test(text)
        || (/\b(?:make|create|design|model|draw|build|mount|modify)\b/i.test(text)
            && /\b(?:cube|fillet|mechanical part|bracket|rounded block|spacer|washer|plate with|gear|assembly|shaft support|flange|enclosure)\b/i.test(text));
}

function missingHardwareInterface(text: string) {
    return /\b(?:fit|attach|mount|mate|bracket|adapter)\w*\b/i.test(text)
        && /\b(?:existing|my|our|i have|i own|i bought|i['’]ve got)\b/i.test(text)
        && !dimensionsOrReference.test(text)
        && !/\b(?:rough sketch|concept|generic|use assumptions|use your best guess)\b/i.test(text);
}

function simpleDrilledStock(request: string) {
    return /\b(?:block|blank|spacer|plate)\b/.test(request)
        && /\b(?:hole|bore)\b[^.]{0,40}\b(?:middle|center|centre)\b/.test(request)
        && !/\b(?:more holes|additional|another|holes|counterbore\w*|all edges|all \d+ exterior|chamfer\w*|fillet\w*|thread\w*|slot\w*|pocket\w*|side port|along [xy]|assembly)\b/.test(request);
}

function registerRequestTools(pi: ExtensionAPI, cwd: string, text: string, fallback: boolean, centered = false) {
    const request = text.toLowerCase();
    const split = request.includes("split") && request.includes("shaft") && request.includes("counterbore");
    const dovetail = request.includes("dovetail") && request.includes("slider");
    const shaftSeat = request.match(
        /[ø⌀]\s*(\d+(?:\.\d+)?)\s+counterbore from (?:the )?y\s*=\s*([-+]?\d+(?:\.\d+)?)\s+end(?: only)?,?\s+(\d+(?:\.\d+)?)\s*mm deep/
    );
    const neckEnd = request.match(
        /\btongue\b[^]{0,350}?\b(?:stays|remains)\s+\d+(?:\.\d+)?\s*mm wide (?:up )?to z\s*=\s*([-+]?\d+(?:\.\d+)?)/
    );
    const grooveDimensions = request.match(
        /\bgroove\b[^]{0,240}?\b(\d+(?:\.\d+)?)\s*mm wide at (?:its |the )?(?:flat )?floor z\s*=\s*([-+]?\d+(?:\.\d+)?)\s+and\s+(\d+(?:\.\d+)?)\s*mm wide at (?:its |the )?(?:open )?top z\s*=\s*([-+]?\d+(?:\.\d+)?)/
    );
    const tongueDimensions = request.match(
        /\btongue\b[^]{0,240}?\b(\d+(?:\.\d+)?)\s*mm wide at z\s*=\s*([-+]?\d+(?:\.\d+)?)\s+and\s+(\d+(?:\.\d+)?)\s*mm wide at z\s*=\s*([-+]?\d+(?:\.\d+)?)/
    );
    const declared = text.match(/\b([a-z][a-z0-9_]*)\s*=\s*model\.param\(\s*["']\1["']\s*,\s*([-+]?\d+(?:\.\d+)?)(?=[,)])/);
    const declaredParameter = declared && { name: declared[1], default: Number(declared[2]) };
    const labels = text.match(/\b(?:named (?:solids|parts),?\s*|(?:solids|parts),?\s+named\s+)([a-z][\w-]*)\s+and\s+([a-z][\w-]*)(?=[.,;]|$)/i)?.slice(1) ?? [];
    const guideLabel = labels.find((label) => /(?:guide|rail)/i.test(label));
    const sliderLabel = labels.find((label) => /(?:slider|carriage)/i.test(label));
    const active = split || dovetail
        ? registerNativeTools(pi, cwd, fallback, true)
        : registerFeatureTools(pi, cwd, request, fallback, centered);

    async function build(kind: string, args: object, cwd: string, signal?: AbortSignal) {
        await writeFile(join(cwd, "geometry-plan.json"), JSON.stringify({ ...args, kind }, null, 2) + "\n", "utf8");
        const source = await pi.exec("python", [runtimeScript("assembly_plan.py")], { cwd, signal, timeout: 10000 });
        if (source.code !== 0) throw new Error((source.stdout + "\n" + source.stderr).trim());
        const result = await pi.exec("python", [
            runtimeScript("build_model.py"), "src/model.py", "--step", "exports/model.step", "--assembly",
        ], { cwd, signal, timeout: 45000 });
        if (result.code !== 0) throw new Error((result.stdout + "\n" + result.stderr).trim());
        return { content: [{ type: "text" as const, text: result.stdout.trim() }], details: {} };
    }

    if (split || !request) pi.registerTool({
        name: "cad_split_support",
        label: "Build split shaft support",
        description: "Create a shaft support with a base, pedestal, barrel and clamp bridge, then split it at the specified Z seam. Fill every field from the request. The parameter is the shaft-bore diameter. Assembly positions use absolute mm. This builds, measures interference and exports STEP.",
        parameters: Type.Object({
            base: box,
            pedestal: box,
            bridge: box,
            barrel: Type.Object({
                diameter: mm, y0: mm, y1: mm,
                x: Type.Number({ description: "X of shaft and barrel centerline" }),
                z: Type.Number({ description: "Z of shaft and barrel centerline" }),
            }),
            base_slots: Type.Object({
                overall_length: Type.Number({ description: "Full Y slot length including ends" }),
                width: Type.Number({ description: "Slot width along X" }), x_centers: centers, y_centers: centers,
            }),
            ...(shaftSeat ? {} : { shaft_seat: Type.Object({
                diameter: Type.Number({ description: "Larger shaft-seat diameter" }),
                depth: Type.Number({ description: "Depth from the named barrel end" }),
                entry_y: Type.Number({ description: "Absolute Y coordinate of the barrel end where the seat opens" }),
            }) }),
            clamp_bolts: drill,
            split: Type.Object({ z: mm, lower_name: Type.String(), upper_name: Type.String() }),
            ...(declaredParameter ? {} : { parameter }),
        }),
        async execute(_id, args, signal, _update, ctx) {
            const seat = shaftSeat && { diameter: Number(shaftSeat[1]), entry_y: Number(shaftSeat[2]), depth: Number(shaftSeat[3]) };
            return build("split_support", {
                ...args, ...(seat && { shaft_seat: seat }), ...(declaredParameter && { parameter: declaredParameter }),
            }, ctx.cwd, signal);
        },
    });

    if (dovetail || !request) pi.registerTool({
        name: "cad_dovetail",
        label: "Build dovetail guide and slider",
        description: "Create two separate pieces: a guide with an X-running undercut groove and a slider with a fitted tongue. Use absolute Z, full section width, and centered X/Y. The named parameter translates the complete slider along X. Builds, verifies interference and exports STEP.",
        parameters: Type.Object({
            ...(guideLabel ? {} : { guide_name: Type.String({ description: "Exact requested guide part label" }) }),
            ...(sliderLabel ? {} : { slider_name: Type.String({ description: "Exact requested slider part label" }) }),
            guide_base: box,
            rail: box,
            ...(grooveDimensions ? {} : { groove: Type.Object({
                floor_z: Type.Number({ description: "Absolute Z of the flat groove floor" }),
                floor_width: Type.Number({ description: "Full Y width at the floor" }),
                opening_z: Type.Number({ description: "Absolute Z of the opening at the top of the rail" }),
                opening_width: Type.Number({ description: "Full Y width at the opening" }),
            }) }),
            guide_mounts: drill,
            slider_plate: box,
            ...(tongueDimensions && neckEnd ? {} : { tongue: Type.Object({
                ...(tongueDimensions ? {} : {
                    bottom_z: Type.Number({ description: "Absolute Z at the bottom of the tongue" }),
                    bottom_width: Type.Number({ description: "Full Y width at the bottom of the tongue" }),
                    shoulder_z: Type.Number({ description: "Absolute Z where the taper ends" }),
                    neck_width: Type.Number({ description: "Full Y width at and above the shoulder" }),
                }),
                ...(neckEnd ? {} : {
                    top_z: Type.Number({ description: "Absolute Z where the constant-width neck ends inside the plate" }),
                }),
            }) }),
            slider_holes: drill,
            transverse_hole: Type.Object({ diameter: mm, x: mm, z: mm }),
            ...(declaredParameter ? {} : { parameter }),
        }),
        async execute(_id, args, signal, _update, ctx) {
            const groove = grooveDimensions ? {
                floor_width: Number(grooveDimensions[1]), floor_z: Number(grooveDimensions[2]),
                opening_width: Number(grooveDimensions[3]), opening_z: Number(grooveDimensions[4]),
            } : args.groove;
            const tongue = {
                ...args.tongue,
                ...(tongueDimensions && {
                    bottom_width: Number(tongueDimensions[1]), bottom_z: Number(tongueDimensions[2]),
                    neck_width: Number(tongueDimensions[3]), shoulder_z: Number(tongueDimensions[4]),
                }),
                ...(neckEnd && { top_z: Number(neckEnd[1]) }),
            };
            return build("dovetail", {
                ...args, groove, tongue,
                ...(declaredParameter && { parameter: declaredParameter }),
                ...(guideLabel && { guide_name: guideLabel }),
                ...(sliderLabel && { slider_name: sliderLabel }),
            }, ctx.cwd, signal);
        },
    });
    if (split || !request) active.push("cad_split_support");
    if (dovetail || !request) active.push("cad_dovetail");
    return active;
}

export default function (pi: ExtensionAPI) {
    const benchmarkPrompt = process.env.PI_CAD_BENCHMARK_INPUT;
    const benchmark = Boolean(benchmarkPrompt && existsSync(benchmarkPrompt));
    if (benchmark && benchmarkPrompt) {
        registerRequestTools(pi, process.cwd(), readFileSync(benchmarkPrompt, "utf8"), false);
    }

    let previous: { tools: string[]; thinking: ReturnType<ExtensionAPI["getThinkingLevel"]> } | undefined;
    let beforeInput: ReturnType<ExtensionAPI["getThinkingLevel"]> | undefined;
    pi.on("input", (event, ctx) => {
        if (event.streamingBehavior || ctx.model?.provider !== "lmstudio" || ctx.model.id !== "qwen3.8-9b-distill") return;
        if (!benchmark && (!cadRequest(event.text) || !pi.getActiveTools().length)) return;
        beforeInput ??= pi.getThinkingLevel();
        pi.setThinkingLevel("low");
    });
    pi.on("before_agent_start", (event, ctx) => {
        if (event.messageType !== "user" || ctx.model?.provider !== "lmstudio" || ctx.model.id !== "qwen3.8-9b-distill") return;
        const request = event.prompt;
        const earlier = ctx.sessionManager.getBranch().flatMap((entry) =>
            entry.type === "message" && entry.message.role === "user" ? [entry.message.content] : []);
        const priorText = earlier.flatMap((content) =>
            typeof content === "string" ? [content] : content.filter((item) => item.type === "text").map((item) => item.text))
            .filter((text) => text !== request);
        const followsCad = priorText.some(cadRequest) &&
            (dimensionsOrReference.test(request) || /\b(?:it|the model|the part|the hole|the bracket)\b/i.test(request)
                && /\b(?:resize|move|adjust|change|wider|narrower|taller|shorter|fillet|export)\b/i.test(request));
        if (!benchmark && !cadRequest(request) && !followsCad) return;
        const tools = pi.getActiveTools().filter((name) => !cadTools.has(name));
        if (!benchmark && !tools.length) return;
        previous = { tools: benchmark ? pi.getActiveTools() : tools, thinking: beforeInput ?? pi.getThinkingLevel() };
        pi.setThinkingLevel("low");
        event.systemPromptOptions.sections["native_cad_workflow"] = workflow;
        if (benchmark) return;

        const hasInterface = event.images?.length || priorText.some((text) => dimensionsOrReference.test(text))
            || earlier.some((content) => typeof content !== "string" && content.some((item) => item.type === "image"));
        if (!hasInterface && missingHardwareInterface(request)) {
            pi.setActiveTools([]);
            return { systemPrompt: "You are a CAD designer. Read the user's request and ask one concise question for the actual mounting interface or dimensions you need before modeling. Refer to the object and adjustment the user described." };
        }
        const simple = simpleDrilledStock(request.toLowerCase());
        const available = registerRequestTools(pi, ctx.cwd, request, true, simple);
        const relevant = simple ? available.filter((name) => name === "cad_solid" || name === "cad_dimensions") : available;
        pi.setActiveTools(simple ? relevant : [...tools.filter((name) => fileTools.has(name)), ...relevant]);
    });
    pi.on("agent_settled", () => {
        if (previous) {
            pi.setActiveTools(previous.tools);
            pi.setThinkingLevel(previous.thinking);
        } else if (beforeInput) {
            pi.setThinkingLevel(beforeInput);
        }
        previous = undefined;
        beforeInput = undefined;
    });
}

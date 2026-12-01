import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runtimeScript, sizeArgs } from "./runtime.ts";
import registerNativeTools from "./cad-tools.ts";

const ref = Type.String({ description: "Name of a previous step" });
const quantity = Type.Union([Type.Number(), Type.String()]);
const optional = Type.Optional(quantity);
const finishedDiameter = "Finished bore diameter in mm. Add clearance when the request gives only the nominal size of a bolt that must pass through.";
const centers = Type.Array(Type.Number(), { minItems: 1 });
const xyz = Type.Tuple([Type.Number(), Type.Number(), Type.Number()]);
const yz = Type.Tuple([Type.Number(), Type.Number()]);
const step = (op: string, fields: Record<string, TSchema>) =>
    Type.Object({ name: Type.String(), op: Type.Literal(op), ...fields }, { additionalProperties: false });
const feature = (op: string, fields: Record<string, TSchema>) =>
    Type.Object({ op: Type.Literal(op), ...fields }, { additionalProperties: false });

const availableSteps = [
    step("stock", { width: quantity, depth: quantity, height: quantity, bottom: optional, x: optional, y: optional }),
    step("block", { x0: quantity, x1: quantity, y0: quantity, y1: quantity, z0: quantity, z1: quantity }),
    step("rounded_prism", { width: quantity, depth: quantity, radius: quantity, z0: quantity, z1: quantity }),
    step("round_all", { body: ref, radius: quantity }),
    step("round_vertical", { body: ref, radius: quantity }),
    step("cylinder_z", { diameter: quantity, z0: quantity, z1: quantity, x: optional, y: optional }),
    step("cylinder_y", { diameter: quantity, y0: quantity, y1: quantity, x: optional, z: optional }),
    step("cylinder_x", { diameter: quantity, x0: quantity, x1: quantity, y: optional, z: optional }),
    step("drill_through_z", { body: ref, diameter: Type.Union([Type.Number(), Type.String()], { description: finishedDiameter }), x: optional, y: optional }),
    step("drill_through_y", { body: ref, diameter: quantity, x: optional, z: optional }),
    step("drill_through_x", { body: ref, diameter: quantity, y: optional, z: optional }),
    step("drill_pattern_z", { body: ref, diameter: Type.Union([Type.Number(), Type.String()], { description: finishedDiameter }), x_centers: centers, y_centers: centers }),
    step("cut_slots_y", { body: ref, overall_length: quantity, width: quantity, x_centers: centers, y_centers: centers, z0: quantity, z1: quantity }),
    step("slot_y", { overall_length: quantity, width: quantity, x: quantity, y: quantity, z0: quantity, z1: quantity }),
    step("prism_x", { yz_points: Type.Array(yz, { minItems: 3 }), x0: quantity, x1: quantity }),
    step("half_z", { body: ref, plane_z: quantity, upper: Type.Boolean() }),
    step("cut", { body: ref, items: Type.Array(ref, { minItems: 1 }) }),
    step("fuse", { body: ref, items: Type.Array(ref, { minItems: 1 }) }),
    step("translate", { body: ref, dx: quantity, dy: quantity, dz: quantity }),
    step("assembly", { parts: Type.Record(Type.String(), ref) }),
];

function relevantSteps(text: string) {
    if (!text) return availableSteps;
    const wanted = new Set(["stock", "block", "cut", "fuse"]);
    if (/\b(?:bore|hole|port|cylind)/.test(text)) {
        ["cylinder_z", "drill_through_z", "drill_pattern_z"].forEach((op) => wanted.add(op));
    }
    if (/\b(?:along y|running along y|axis y)\b/.test(text)) {
        ["cylinder_y", "drill_through_y", "prism_x"].forEach((op) => wanted.add(op));
    }
    if (/\b(?:along x|axis x|positive-x face|side port)\b/.test(text)) {
        ["cylinder_x", "drill_through_x", "prism_x"].forEach((op) => wanted.add(op));
    }
    if (/\b(?:round|fillet|pocket)/.test(text)) {
        ["round_all", "round_vertical", "rounded_prism"].forEach((op) => wanted.add(op));
    }
    if (/\bslots?\b/.test(text)) ["slot_y", "cut_slots_y"].forEach((op) => wanted.add(op));
    if (/\b(?:gusset|rib|groove|dovetail)/.test(text)) wanted.add("prism_x");
    if (/\b(?:split|half|halves|seam)\b/.test(text)) wanted.add("half_z");
    if (/\b(?:assembly|separate solid|two-solid)\b/.test(text)) wanted.add("assembly");
    if (/\b(?:offset|travel|translate|slider)\b/.test(text)) wanted.add("translate");
    return availableSteps.filter((schema) => wanted.has(schema.properties.op.const));
}

export default function (pi: ExtensionAPI, cwd: string, requestText: string, fallback: boolean, centered: boolean, autoBrief: boolean) {
    const active = registerNativeTools(pi, cwd, fallback, true);
    const nominal = centered && requestText.match(/\bfor (?:an? )?(?:m\s*([0-9.]+)|([0-9.]+)\s*mm) bolt\b/);
    const namedHole = /[ø⌀]|\b(?:diameter|\d+(?:\.\d+)?\s*mm (?:through[- ]?)?(?:hole|bore))\b/.test(requestText);
    const fastener = nominal && !namedHole ? Number(nominal[1] ?? nominal[2]) : 0;
    const clearance = fastener >= 3 && fastener <= 10 ? fastener + 0.5 : undefined;
    const defaultCorners = centered && /\brounded\b/.test(requestText)
        && !/\b(?:r\s*\d+(?:\.\d+)?|radius)\b/.test(requestText);
    async function savePlan(ctx: { cwd: string }, signal: AbortSignal | undefined, args: unknown) {
        await writeFile(join(ctx.cwd, "geometry-plan.json"), JSON.stringify(args, null, 2) + "\n", "utf8");
        const result = await pi.exec("python", [runtimeScript("native_plan.py")], { cwd: ctx.cwd, signal, timeout: 10000 });
        if (result.code !== 0) throw new Error((result.stderr + "\n" + result.stdout).trim());
        const build = await pi.exec("python", ["-X", "utf8", runtimeScript("build_model.py"), "src/model.py", "--step", "exports/model.step", ...sizeArgs(args)], {
            cwd: ctx.cwd, signal, timeout: 35000,
        });
        if (build.code !== 0) throw new Error((build.stderr + "\n" + build.stdout).trim());
        return { content: [{ type: "text" as const, text: (result.stdout + build.stdout).trim() }], details: {} };
    }

    const possibleCuts = [
        feature("drill_pattern_z", { diameter: Type.Number({ description: finishedDiameter }), x_centers: centers, y_centers: centers }),
        ...(requestText === "" || requestText.includes("counterbore") ? [
            feature("counterbore_z", { diameter: Type.Number(), floor: Type.Number(), x: Type.Optional(Type.Number()), y: Type.Optional(Type.Number()) }),
        ] : []),
        ...(requestText === "" || /\b(?:along x|positive-x face|side port)\b/.test(requestText) ? [
            feature("drill_from_positive_x", { diameter: Type.Number(), stop: Type.Number(), y: Type.Number(), z: Type.Number() }),
        ] : []),
        ...(requestText === "" || requestText.includes("along y") ? [
            feature("drill_pattern_y", { diameter: Type.Number(), x_centers: centers, z_centers: centers }),
        ] : []),
        ...(requestText === "" || /\bslots?\b/.test(requestText) ? [
            feature("cut_slots_y", { overall_length: Type.Number(), width: Type.Number(), x_centers: centers, y_centers: centers, z0: Type.Number(), z1: Type.Number() }),
        ] : []),
        ...(requestText === "" || requestText.includes("pocket") ? [
            feature("rounded_prism", { width: Type.Number(), depth: Type.Number(), radius: Type.Number(), z0: Type.Number(), z1: Type.Number() }),
        ] : []),
    ];
    const steppedBores = requestText.includes("mounting holes") && requestText.includes("counterbore")
        && /\b(?:along x|positive-x face|side port)\b/.test(requestText);
    const bracketBores = requestText.includes("slots") && requestText.includes("bore along y")
        && requestText.includes("bolt holes");
    const portIntoAxialBore = requestText.includes("opens into the main bore")
        || requestText.includes("opens into the axial bore");
    let cutFields: TSchema = centered
        ? Type.Array(feature("drill_pattern_z", clearance === undefined
            ? { diameter: Type.Number({ description: finishedDiameter }) } : {}), { minItems: 1, maxItems: 1 })
        : Type.Array(Type.Union(possibleCuts));
    if (steppedBores) cutFields = Type.Object({
        mounting_holes: feature("drill_pattern_z", {
            diameter: Type.Number({ description: "Diameter of the four foot mounting holes" }),
            x_centers: centers, y_centers: centers,
        }),
        axial_bore: feature("drill_through_z", {
            diameter: Type.Number({ description: "Diameter of the main axial Z through bore" }),
            x: Type.Number({ description: "X of the bore axis" }),
            y: Type.Number({ description: "Y of the bore axis" }),
        }),
        upper_counterbore: feature("counterbore_z", {
            diameter: Type.Number({ description: "Diameter of the short upper Z counterbore" }),
            floor: Type.Number({ description: "Absolute Z at its shoulder, the lower end of the counterbore" }),
            x: Type.Number(), y: Type.Number(),
        }),
        positive_x_port: feature("drill_from_positive_x", {
            diameter: Type.Number({ description: "Diameter of the separate cross port" }),
            ...(portIntoAxialBore ? {} : {
                stop: Type.Number({ description: "Absolute X coordinate where the port ends" }),
            }),
            y: Type.Number({ description: "Y of the port axis" }),
            z: Type.Number({ description: "Z height of the port axis" }),
        }),
    }, { additionalProperties: false });
    if (bracketBores) cutFields = Type.Object({
        base_slots: feature("cut_slots_y", {
            overall_length: Type.Number({ description: "Total slot length along Y, including both round ends" }),
            width: Type.Number({ description: "Width along X" }), x_centers: centers, y_centers: centers,
            z0: Type.Number(), z1: Type.Number(),
        }),
        upright_pilot: feature("drill_pattern_y", {
            diameter: Type.Number({ description: "Diameter of the main bore in the upright" }),
            x_centers: centers, z_centers: centers,
        }),
        upright_bolts: feature("drill_pattern_y", {
            diameter: Type.Number({ description: "Diameter of each upright bolt hole" }),
            x_centers: centers, z_centers: centers,
        }),
    }, { additionalProperties: false });
    let stockFields: TSchema = steppedBores && requestText.includes("vertical corners") ? Type.Object({
        foot: feature("stock", {
            width: Type.Number({ description: "Exact foot X size" }),
            depth: Type.Number({ description: "Exact foot Y size" }),
            height: Type.Number({ description: "Exact foot thickness along Z" }),
            bottom: Type.Optional(Type.Number()),
        }),
        rounded_riser: feature("rounded_prism", {
            width: Type.Number({ description: "Riser X size" }),
            depth: Type.Number({ description: "Riser Y size" }),
            radius: Type.Number({ description: "Radius of its four vertical corners" }),
            z0: Type.Number({ description: "Z at the foot's top" }),
            z1: Type.Number({ description: "Absolute Z at the riser's top" }),
        }),
    }, { additionalProperties: false }) : Type.Array(Type.Union([
        feature("stock", { width: Type.Number(), depth: Type.Number(), height: Type.Number(), bottom: Type.Optional(Type.Number()) }),
        feature("block", { x0: Type.Number(), x1: Type.Number(), y0: Type.Number(), y1: Type.Number(), z0: Type.Number(), z1: Type.Number() }),
        feature("rounded_prism", { width: Type.Number(), depth: Type.Number(), radius: Type.Number(), z0: Type.Number(), z1: Type.Number() }),
        feature("prism_x", { yz_points: Type.Array(yz, { minItems: 3 }), x0: Type.Number(), x1: Type.Number() }),
        feature("symmetric_prisms_x", {
            yz_points: Type.Array(yz, { minItems: 3 }), x_centers: centers,
            thickness: Type.Number({ description: "Full thickness along X of each prism" }),
        }),
    ]), { minItems: 1 });
    if (bracketBores && requestText.includes("gussets")) {
        const absoluteBlock = feature("block", {
            x0: Type.Number(), x1: Type.Number(), y0: Type.Number(), y1: Type.Number(),
            z0: Type.Number(), z1: Type.Number(),
        });
        stockFields = Type.Object({
            base: absoluteBlock,
            upright: absoluteBlock,
            paired_gussets: feature("symmetric_prisms_x", {
                yz_points: Type.Array(yz, { minItems: 3, description: "The ordered (Y,Z) vertices of one gusset" }),
                x_centers: centers,
                thickness: Type.Number({ description: "Thickness of each gusset along X" }),
            }),
        }, { additionalProperties: false });
    }
    if (defaultCorners) {
        stockFields = Type.Array(feature("rounded_prism", {
            width: Type.Number(), depth: Type.Number(), z0: Type.Number(), z1: Type.Number(),
        }), { minItems: 1, maxItems: 1 });
    }

    pi.registerTool({
        name: "cad_solid",
        label: "Make a fused CAD part",
        description: "Build one block or fuse several stocks into one part, then apply all cuts in order. Dimensions are millimetres. Stock width is X and depth is Y. Z extents and port stops are absolute. A drill pattern cuts every combination of its center coordinates."
            + (autoBrief ? " This tool writes the dimensioned design brief before generating the source." : ""),
        parameters: Type.Object({
            stocks: stockFields,
            cuts: cutFields,
            ...(centered || steppedBores || bracketBores ? {} : {
                void: Type.Array(xyz, { minItems: 1, description: "Interior points that must be empty after the cuts" }),
            }),
        }),
        async execute(_id, args, signal, _update, ctx) {
            return savePlan(ctx, signal, centered ? {
                ...args, centered_bore: true, corner_default: defaultCorners, clearance, design_brief: autoBrief,
            } : args);
        },
    });

    pi.registerTool({
        name: "cad_construct",
        label: "Create a native CAD model",
        description: "Build editable src/model.py from ordered feature steps. The last step is the finished body or assembly. Stock is centered in X/Y and starts at bottom. Cylinders use diameter and exact endpoints. Use earlier step names for bodies and a quoted parameter name for a varying dimension.",
        parameters: Type.Object({
            steps: Type.Array(Type.Union(relevantSteps(requestText)), { minItems: 1 }),
            solids: Type.Integer({ minimum: 1, description: "Number of separate solid occurrences expected" }),
            void: Type.Optional(Type.Array(xyz, { description: "Actual points that must be empty, such as a centerline within a bore" })),
            material: Type.Optional(Type.Array(xyz)),
            parameter: Type.Optional(Type.Object({ name: Type.String(), default: Type.Number() })),
        }),
        async execute(_id, args, signal, _update, ctx) {
            return savePlan(ctx, signal, { ...args, result: args.steps.at(-1)?.name });
        },
    });
    return [...active, "cad_solid", "cad_construct"];
}

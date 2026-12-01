import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const entries = Type.Array(Type.String({ minLength: 1 }), { minItems: 1 });

export default function registerCadPlan(pi: ExtensionAPI) {
    pi.registerTool({
        name: "cad_plan",
        label: "Write CAD design brief",
        description: "Turn an underspecified CAD request into a dimensioned brief. Record the chosen part, dimensions and axes, ordered features, assumptions, and geometry checks. Creates the source and export folders so the CAD build can begin immediately.",
        defaultActive: false,
        parameters: Type.Object({
            part: Type.String({ minLength: 1, description: "Part and intended use in one sentence" }),
            dimensions: entries,
            size: Type.Tuple([Type.Number({ minimum: 0 }), Type.Number({ minimum: 0 }), Type.Number({ minimum: 0 })],
                { description: "Finished width, depth, and height in mm. Match the feature dimensions. For a solid circular loft use the largest diameter for both width and depth." }),
            features: entries,
            assumptions: entries,
            checks: entries,
        }),
        async execute(_id, args, _signal, _update, ctx) {
            const sourceDir = join(ctx.cwd, "src");
            await Promise.all([
                mkdir(sourceDir, { recursive: true }),
                mkdir(join(ctx.cwd, "exports"), { recursive: true }),
            ]);
            const sections = [
                ["Dimensions and placement", args.dimensions],
                ["Feature order", args.features],
                ["Assumptions", args.assumptions],
                ["Checks", args.checks],
            ] as const;
            const size = `Finished size in X × Y × Z: ${args.size.join(" × ")} mm.`;
            const brief = ["# CAD design brief", args.part, size, ...sections.map(([title, values]) =>
                `## ${title}\n\n${values.map((value) => `- ${value}`).join("\n")}`,
            )].join("\n\n");
            await writeFile(join(sourceDir, "design.md"), brief + "\n", "utf8");
            return { content: [{ type: "text", text: `Wrote src/design.md. ${size} Build the part at this size.` }], details: {} };
        },
    });
}

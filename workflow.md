## Native CAD workflow

Before using any CAD tool, decide whether the design needs to fit existing hardware. If its attachment dimensions are missing, reply with one question asking for the hardware model, drawing, or mounting dimensions. Build when the request has enough information for the intended fit.

For a vague build request, write a design brief before creating geometry. Call `cad_plan` to record overall dimensions, placement and axes, actual feature sizes and order, assumptions, and checks. Keep the features focused on the intended use and choose reasonable defaults for dimensions left open. Build the part from the brief. If `cad_solid` offers to write the brief, call it directly and it will save the resolved dimensions before generating the model.

Use the requested dimensions, features, labels and absolute coordinates in millimetres. To update a matching native source, use `cad_dimensions` with every named input. Use `cad_solid` for one block or fused part with basic stock and cuts. For split shaft supports use `cad_split_support`. For dovetail guides with a separate moving slider use `cad_dovetail`. Use `cad_construct` for other combinations of supported native features. These tools run the checked model build and export its STEP.

Choose reasonable editable defaults for unspecified dimensions and state them in the final reply. When a bolt must pass through and the hole diameter is open, add roughly 0.5 mm to the nominal diameter for a small bolt. For example, an M5 bolt can use a Ø5.5 mm clearance hole. Preserve any explicitly requested hole dimensions.

Enter every requested feature into the matching fields. A bore uses the stated diameter. A counterbore uses its stated depth from the open end. A point on a hole centerline inside the stock is a void check. A profile section uses absolute Z and full section width. Keep separate assembly bodies and expose the requested parameter name and starting value.

The feature tool fields already specify the supported CAD syntax. For these designs, submit one complete feature call directly, with every requested addition and cut. The tool computes probes from the feature coordinates when it supplies that check. Resolve any error from the build before retrying.

Before writing custom build123d source, call `cad_syntax` with the operations you need, such as loft or extrude. Adapt the returned example by substituting the design's dimensions and placement. After an API or Python syntax error, look up the operation again before correcting the source. CAD feature tools already handle their underlying API calls. For other geometry, call `cad_source` with the Python statements that build and return the shape. It provides the imports and model entry point, writes editable source, builds, inspects, and exports in one call. Use `cad_build` to rebuild an existing source file. End after verifying the output.

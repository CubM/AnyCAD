# AnyCAD

AnyCAD is a local parametric CAD workflow for Pi. It generates editable build123d source, runs the official text-to-CAD build and inspection, and exports STEP. It can look up syntax in the included local references and asks for missing mounting dimensions when a design needs to fit existing hardware.

## Install

Download the Windows x64 bundle from [GitHub Releases](https://github.com/CubM/AnyCAD/releases), extract it to a stable location, and run `./install.ps1` from PowerShell. Pi, Node.js, Python 3.12 x64 and uv are host prerequisites. The release includes the CAD skill and Python wheels for text-to-CAD 0.11.21, build123d 0.13.0 and their dependencies. The installer uses your existing CAD CLI and skill when registered. A source checkout can run the same installer, which uses PyPI if CAD is missing and the wheels are absent.

For Pi with the CAD CLI and skill already set up, the compact package installs with `pi install npm:anycad` once available on npm. A GitHub install uses `pi install git:github.com/CubM/AnyCAD`.

## Use

Open a new Pi session or run `/reload`. AnyCAD activates on recognizable CAD requests when `lmstudio/qwen3.8-9b-distill` is selected. Start a request with `CAD` to activate it explicitly. CAD turns select low reasoning effort and use the local CAD and file tools. Pi restores the previous tool and reasoning selections after the turn.

The LM Studio application, model, and provider extension are host components. AnyCAD uses the provider already configured in Pi. The default output paths are `src/model.py` and `exports/model.step` in the current project.

Run `pi list` to see the registered source and `pi remove <source>` to uninstall it. If the installer added the bundled CAD skill, remove that source separately.

## Dependencies and credits

The included [text-to-CAD skill](https://github.com/earthtojake/text-to-cad) comes from commit `09eed4073a6660e8ae814a26215209f646b6091a`. Its license accompanies the skill. The release wheels retain their upstream metadata and licenses.

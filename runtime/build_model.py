"""Build, inspect, and optionally export one text-to-CAD model through its official CLI."""

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


MODEL_ID = re.compile(r"(?mi)^\s*id:\s*([0-9a-f-]{36})\s*$")


def run_cad(directory, *args):
    executable = shutil.which("cad")
    if not executable:
        raise RuntimeError("cad is unavailable on PATH")
    environment = {
        **os.environ,
        "PYTHONIOENCODING": "utf-8",
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
    }
    wheelhouse = Path(__file__).resolve().parents[1] / "vendor/wheels"
    if wheelhouse.is_dir():
        existing_links = environment.get("UV_FIND_LINKS", "")
        environment["UV_FIND_LINKS"] = f"{wheelhouse.as_uri()} {existing_links}".strip()
    with tempfile.TemporaryFile() as log:
        process = subprocess.run(
            [executable, *args], cwd=directory, env=environment, timeout=110,
            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, check=False,
        )
        log.seek(0)
        output = log.read().decode("utf-8", errors="replace")
    if process.returncode:
        raise RuntimeError(output.strip()[-1800:] or f"cad exited with {process.returncode}")
    return output


def build(directory, source):
    output = run_cad(directory, "run", str(source))
    identifiers = MODEL_ID.findall(output)
    if len(identifiers) != 1:
        raise RuntimeError(
            "Expected one model ID from cad run. Ensure one decorated model is called "
            'under if __name__ == "__main__". ' + output.strip()[-550:]
        )
    return identifiers[0], output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--step", type=Path, help="Export the verified build to this path.")
    parser.add_argument("--assembly", action="store_true", help="Check interference before export.")
    parser.add_argument("--expect-size", type=json.loads, help="Design brief overall X, Y, Z dimensions in millimetres.")
    args = parser.parse_args()
    cwd = Path.cwd()
    try:
        identifier, output = build(cwd, args.source)
        print(output.rstrip())
        summary = run_cad(cwd, "model", "inspect", identifier).replace("\r\n", "\n")
        print("cad model inspect", identifier)
        print(summary.split("\nclosure\n", 1)[0].strip())
        if args.expect_size:
            bounds = json.loads(run_cad(cwd, "model", "inspect", identifier, "--query", "summary", "--json"))["summary"]["bounds"]
            size = None if bounds is None else [round(value, 4) for value in bounds["size"]]
            if size is None or any(abs(actual - planned) > 0.02
                                   for actual, planned in zip(size, args.expect_size, strict=True)):
                raise RuntimeError(f"Built XYZ size {size} differs from the design brief {args.expect_size} mm. Correct the source before exporting.")
            print("Built XYZ size matches the design brief.")
        count = re.search(r"(?mi)^\s*parts\s+(\d+)\b", summary)
        if args.assembly or (count and int(count.group(1)) > 1):
            print("cad model interference", identifier)
            print(run_cad(cwd, "model", "interference", identifier).strip())
        if args.step:
            args.step.parent.mkdir(parents=True, exist_ok=True)
            print(run_cad(cwd, "model", "export", identifier, str(args.step)).strip())
    except (RuntimeError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"CAD build stopped. {error}\n")


if __name__ == "__main__":
    main()

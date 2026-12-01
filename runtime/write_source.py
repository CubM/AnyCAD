"""Write a model with AnyCAD's standard build123d entry point."""

import ast
import json
from pathlib import Path
import sys
import textwrap


def is_main_guard(node):
    return isinstance(node, ast.If) and ast.unparse(node.test) in (
        "__name__ == '__main__'", "'__main__' == __name__",
    )


def is_model_invocation(node, names):
    value = getattr(node, "value", None)
    return isinstance(value, ast.Call) and isinstance(value.func, ast.Name) and value.func.id in names


def model_body(code):
    tree = ast.parse(code)
    if any(isinstance(node, ast.Return) for node in tree.body):
        return "", code, "part"
    defined = [node for node in tree.body if isinstance(node, ast.FunctionDef)]
    preferred = [node for node in defined if node.name == "part"
                 or any(ast.unparse(item) == "model" for item in node.decorator_list)]
    functions = preferred or defined
    if len(functions) != 1:
        return "", code, "part"
    function = functions[0]
    if function.args.posonlyargs or function.args.args or function.args.kwonlyargs:
        raise ValueError("The CAD model function needs zero arguments.")
    support = [
        node for node in tree.body
        if node is not function and not is_main_guard(node)
        and not is_model_invocation(node, {function.name})
    ]
    lines = code.splitlines()
    body = textwrap.dedent("\n".join(lines[function.body[0].lineno - 1:function.body[-1].end_lineno]))
    if function.body[0].lineno == function.lineno:
        body = "\n".join(map(ast.unparse, function.body))
    return ast.unparse(ast.Module(body=support, type_ignores=[])), body, function.name


def check_apis(tree, verified):
    missing = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call) or not isinstance(node.func, (ast.Name, ast.Attribute)):
            continue
        name = ast.unparse(node.func)
        operation = name.rsplit(".", 1)[-1]
        if name.startswith(("bd.", "build123d.")):
            if name.split(".", 1)[1] not in verified:
                missing.add(name)
        elif name.startswith("model.") and name not in verified:
            missing.add(name)
        elif (operation == "export" or operation.startswith("export_")) and name not in verified:
            missing.add(name)
    if missing:
        raise ValueError("Call cad_syntax for these unverified operations or let AnyCAD export STEP: " + ", ".join(sorted(missing)))


def main():
    payload = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    code = textwrap.dedent(payload["body"]).strip("\n")
    extra, body, name = model_body(code)
    setup = ast.parse("\n\n".join(filter(None, (payload.get("setup"), extra))))
    future = [node for node in setup.body if isinstance(node, ast.ImportFrom) and node.module == "__future__"]
    support = [node for node in setup.body if node not in future and not is_main_guard(node)
               and not is_model_invocation(node, {name, "part"})]
    source = "\n\n\n".join(filter(None, (
        "\n".join(map(ast.unparse, future)),
        "import build123d as bd\nfrom cad import model",
        ast.unparse(ast.Module(body=support, type_ignores=[])),
        "@model\ndef part():\n" + textwrap.indent(body, "    "),
        'if __name__ == "__main__":\n    part()\n',
    )))
    output = Path("src/model.py")
    compile(source, str(output), "exec")
    check_apis(ast.parse(source), set(payload.get("verifiedApis", [])))
    output.parent.mkdir(exist_ok=True)
    output.write_text(source, encoding="utf-8")


if __name__ == "__main__":
    main()

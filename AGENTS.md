# AnyCAD source authoring

Before writing src/model.py, ALWAYS call cad_syntax first for every primitive and operation you plan to use. Never guess build123d or cad keyword arguments.

Never write export(...) inside src/model.py unless cad_syntax explicitly shows it; let cad_build export the @model return value.

Use this complete 12-line template for a hand-authored model. Substitute the verified geometry inside `part()`.

```python
from cad import model
import build123d as bd


@model
def part():
    solid = bd.Box(20, 20, 10)
    return solid


if __name__ == "__main__":
    part()
```

`cad_source` supplies this wrapper when you give it the build function's body. `cad_construct` takes named geometry operations and writes editable `src/model.py` before building it.

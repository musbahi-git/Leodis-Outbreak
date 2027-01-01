"""Restore one verified iPhone export without retaining files removed in Unity."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import sys
import zipfile


def restore(base_zip, update_zip, output):
    root = Path(output)
    root.mkdir(parents=True, exist_ok=False)
    with zipfile.ZipFile(base_zip) as base, zipfile.ZipFile(update_zip) as update:
        manifest = json.loads(update.read("export-manifest.json"))
        changed = set(update.namelist())
        for name, digest in manifest.items():
            path = PurePosixPath(name)
            if path.is_absolute() or ".." in path.parts or "\\" in name or str(path) != name:
                raise ValueError("Invalid export path")
            rel = "iOS/" + name
            if rel in changed:
                data = update.read(rel)
            else:
                data = base.read("Builds/" + rel)
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError("Input mismatch: " + name)
            dest = root / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open("xb") as f:
                f.write(data)
        print(f"Verified {len(manifest)} files. Replaced or added {len(changed)-1}.")


if __name__ == "__main__":
    restore(*sys.argv[1:])

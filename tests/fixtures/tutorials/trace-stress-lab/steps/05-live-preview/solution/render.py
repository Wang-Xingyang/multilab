import os
from pathlib import Path


def load_rows(path):
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        name, value = line.split(",")
        rows.append((name, float(value)))
    return rows


def main():
    rows = load_rows(Path(__file__).with_name("data") / "rows.csv")
    total = sum(value for _, value in rows)
    print(f"rows={len(rows)} total={total:.1f}")
    out_dir = os.environ.get("MULTILAB_PREVIEW_DIR")
    if out_dir:
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        items = "".join(f"<li>{name}: {value:.1f}</li>" for name, value in rows)
        html = (
            "<!DOCTYPE html>\n<html lang=\"zh-CN\"><head><meta charset=\"UTF-8\">"
            "<title>行汇总</title></head><body>"
            f"<h1>行汇总</h1><ul>{items}</ul><p>total={total:.1f}</p>"
            "</body></html>\n"
        )
        (out / "index.html").write_text(html, encoding="utf-8")


if __name__ == "__main__":
    main()

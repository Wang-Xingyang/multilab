from pathlib import Path


def load_values(path):
    return [
        float(line.strip())
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def main():
    values = load_values(Path(__file__).with_name("data") / "values.csv")
    mean = sum(values) / len(values) if values else 0.0
    spread = 0.0  # TODO: 用 max(values) - min(values) 替换 0.0
    print(f"count={len(values)} mean={mean:.1f} range={spread:.1f}")


if __name__ == "__main__":
    main()

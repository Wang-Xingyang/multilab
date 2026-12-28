from pathlib import Path


def load_values(path):
    return [
        float(line.strip())
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def main():
    values = load_values(Path(__file__).with_name("data") / "values.csv")
    mean = 0.0  # TODO: 用 sum(values) / len(values) 替换 0.0
    print(f"count={len(values)} mean={mean:.1f}")


if __name__ == "__main__":
    main()

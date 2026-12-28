from pathlib import Path


def main():
    path = Path(__file__).with_name("data") / "values.csv"
    values = [
        float(line.strip())
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    print(f"report count={len(values)} total={sum(values):.1f}")


if __name__ == "__main__":
    main()

from pathlib import Path


def main():
    path = Path(__file__).with_name("data") / "values.csv"
    values = [
        float(line.strip())
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    summary = "pending"  # TODO: 改为 report count=... total=...
    print(summary)


if __name__ == "__main__":
    main()

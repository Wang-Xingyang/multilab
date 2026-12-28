from pathlib import Path
import sys

import numpy as np
import pandas as pd

CSV_PATH = Path(__file__).with_name("data") / "scores.csv"


def main():
    frame = pd.read_csv(CSV_PATH)
    scores = frame["score"].to_numpy()
    print("解释器:", sys.executable)
    print("平均分:", round(float(np.mean(scores)), 1))


if __name__ == "__main__":
    main()

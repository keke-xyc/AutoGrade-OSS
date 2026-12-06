"""Fetch the pinned, Apache-2.0 PaddlePaddle orientation weights."""
from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

SOURCE = ("https://huggingface.co/PaddlePaddle/PP-LCNet_x1_0_doc_ori_onnx"
          "/resolve/7330ab7039123e46af2dc03154b9969aa412c61d/inference.onnx")
SIZE = 6_788_069
SHA256 = "af9a0a4f317ff0709ce752067807f819cb15d883f8ecad89f28df1c6ee2d9c92"
DESTINATION = Path(__file__).resolve().with_name("doc_orientation.onnx")


def main():
    if DESTINATION.is_file() and DESTINATION.stat().st_size == SIZE:
        if sha256(DESTINATION.read_bytes()).hexdigest() == SHA256:
            print("Orientation weights already verified.")
            return
    with urlopen(SOURCE, timeout=45) as response:
        weights = response.read(SIZE + 1)
    if len(weights) != SIZE or sha256(weights).hexdigest() != SHA256:
        raise SystemExit("Orientation weights failed the size or SHA-256 check.")
    with NamedTemporaryFile(dir=DESTINATION.parent, delete=False) as temporary:
        temporary.write(weights)
        path = Path(temporary.name)
    try:
        path.replace(DESTINATION)
    finally:
        path.unlink(missing_ok=True)
    print("Orientation weights downloaded and verified.")


if __name__ == "__main__":
    main()

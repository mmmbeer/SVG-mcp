"""Generate a grayscale subject matte locally with the U-2-Net portrait/object model."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path
import sys

import numpy as np
import onnxruntime as ort
from PIL import Image


def matte(model, source):
    if sha256(model).hexdigest() != "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8":
        raise ValueError("Expected the documented u2netp.onnx weights")
    with Image.open(BytesIO(source), formats=["JPEG", "PNG"]) as im:
        if im.width * im.height > 4_000_000 or max(im.size) > 8192:
            raise ValueError("Use an image up to four megapixels")
        size = im.size
        rgb = im.convert("RGB").resize((320, 320), Image.Resampling.LANCZOS)
    image = np.asarray(rgb, dtype=np.float32)
    image /= max(1, image.max())
    image -= [0.485, 0.456, 0.406]
    image /= [0.229, 0.224, 0.225]
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(model, options, providers=["CPUExecutionProvider"])
    output = session.run([session.get_outputs()[0].name], {
        session.get_inputs()[0].name: image.transpose(2, 0, 1)[None]
    })[0][0, 0]
    span = np.ptp(output)
    if not np.isfinite(span) or span < 1e-5:
        raise ValueError("No subject detected. Try foreground and background seeds.")
    result = ((output - output.min()) / span * 255).round().astype(np.uint8)
    return Image.fromarray(result).resize(size, Image.Resampling.BILINEAR)


if __name__ == "__main__":
    matte(Path(sys.argv[1]).read_bytes(), sys.stdin.buffer.read(1_200_001)).save(
        sys.stdout.buffer, format="PNG"
    )

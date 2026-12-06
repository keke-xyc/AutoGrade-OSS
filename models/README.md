# Document orientation model

`doc_orientation.onnx` is the unmodified PaddlePaddle **PP-LCNet_x1_0_doc_ori** model, licensed under Apache-2.0 (see `LICENSE`). Run `python models/fetch_orientation.py` once to download and verify the pinned file. The Docker build does this automatically. Inference runs locally with ONNX Runtime, NumPy and OpenCV; photos are not sent to the model host.

- Source: https://huggingface.co/PaddlePaddle/PP-LCNet_x1_0_doc_ori_onnx/tree/7330ab7039123e46af2dc03154b9969aa412c61d
- File: `inference.onnx`, 6,788,069 bytes
- SHA256: `af9a0a4f317ff0709ce752067807f819cb15d883f8ecad89f28df1c6ee2d9c92`
- Labels: `0`, `90`, `180`, `270`, applied as counterclockwise corrections after EXIF normalization.
- Input: RGB; square crops from the two ends and center of the longer axis, each resized to 256 with OpenCV bilinear interpolation and center cropped to 224; float32 `/255`, mean `[0.485, 0.456, 0.406]`, std `[0.229, 0.224, 0.225]`; NCHW batch 3. Cropping before resizing bounds memory for extreme aspect ratios; it can differ slightly from upstream's resize-then-crop rounding. Different spatial crops retain headings and footers that are absent from fraction-only centers.
- Policy: average the three probability vectors and apply the highest-scoring class only when its mean score is at least 0.6 and at least two crops predict that class; otherwise keep the EXIF-normalized direction. A 0.5 threshold turned a rotated fraction worksheet the wrong way during local evaluation. The stricter rule can leave sideways pages unchanged and is not a calibrated homework accuracy guarantee. For square images the crops coincide, so agreement is not independent evidence. Rotation uses exact quarter turns without interpolation or trimming the full photo.

Only new photo uploads and server-generated photo previews are normalized. Original file bytes remain untouched. Saved full images and thumbnails share the corrected direction, so OCR, grading, red-pen coordinates and exports all refer to the same image. Existing homework and rendered PDF pages are not rewritten. Browser-generated JPG/PNG/WebP selection previews still show the browser-decoded original; automatic normalization happens when submitted.

"""Local orientation inference and exact quarter-turn corrections; no remote calls."""
import hashlib
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np
from PIL import Image, ImageDraw, ImageFont

import orientation


class OrientationTests(unittest.TestCase):
    def test_all_quarter_turns_preserve_pixels_and_input(self):
        pixels = np.arange(8*6*3, dtype=np.uint8).reshape(8, 6, 3)
        with Image.fromarray(pixels) as image:
            for index in range(4):
                with self.subTest(angle=index*90):
                    scores = np.full((1, 4), .01, np.float32)
                    scores[0, index] = .97
                    session = Mock()
                    session.get_inputs.return_value = [SimpleNamespace(name="x")]
                    session.run.return_value = [np.repeat(scores, 3, axis=0)]
                    with patch.object(orientation, "_session", session), orientation.upright_photo(image) as result:
                        np.testing.assert_array_equal(np.asarray(result), np.rot90(pixels, index))
                        np.testing.assert_array_equal(np.asarray(image), pixels)
                        self.assertIsNot(result, image)

    def test_uncertain_prediction_keeps_exif_normalized_direction(self):
        session = Mock()
        session.get_inputs.return_value = [SimpleNamespace(name="x")]
        session.run.return_value = [np.array([[.21, .59, .10, .10]]*3, np.float32)]
        with Image.new("RGB", (60, 90), "red") as image:
            with patch.object(orientation, "_session", session), orientation.upright_photo(image) as result:
                self.assertEqual(result.size, image.size)
                self.assertEqual(result.tobytes(), image.tobytes())

    def test_rgb_normalization_and_panorama_memory_are_bounded(self):
        session = Mock()
        session.get_inputs.return_value = [SimpleNamespace(name="x")]
        session.run.return_value = [np.array([[1, 0, 0, 0]]*3, np.float32)]
        with Image.new("RGB", (1, 50000), (255, 128, 0)) as image:
            with patch.object(orientation, "_session", session), orientation.upright_photo(image):
                tensor = session.run.call_args.args[1]["x"]
                self.assertEqual(tensor.shape, (3, 3, 224, 224))
                self.assertEqual(tensor.dtype, np.float32)
                self.assertTrue(tensor.flags.c_contiguous)
                expected = (np.array([1, 128/255, 0]) - [.485, .456, .406]) / [.229, .224, .225]
                np.testing.assert_allclose(tensor[0, :, 100, 100], expected, atol=1e-6)

    def test_one_confident_crop_cannot_override_other_two_regions(self):
        session = Mock()
        session.get_inputs.return_value = [SimpleNamespace(name="x")]
        session.run.return_value = [np.array([[.003, .991, .003, .003], [.44, .43, .07, .06], [.44, .43, .07, .06]], np.float32)]
        with Image.new("RGB", (60, 90), "red") as image:
            with patch.object(orientation, "_session", session), orientation.upright_photo(image) as result:
                self.assertEqual(result.size, image.size)

    def test_bundled_model_corrects_four_rotations_of_synthetic_worksheet(self):
        model = Path(orientation.__file__).parent / "models/doc_orientation.onnx"
        self.assertEqual(hashlib.sha256(model.read_bytes()).hexdigest(),
                         "af9a0a4f317ff0709ce752067807f819cb15d883f8ecad89f28df1c6ee2d9c92")
        with Image.new("RGB", (1000, 1200), "white") as upright:
            draw = ImageDraw.Draw(upright)
            font = ImageFont.load_default(size=30)
            draw.text((80, 80), "MATH PRACTICE - Grade 4", font=font, fill="black")
            draw.text((80, 140), "Name: Alex      Date: October 28", font=font, fill="black")
            for row in range(12):
                draw.text((80, 240+row*65), f"{row+1}. 18 + 24 = 42      56 - 19 = 37", font=font, fill="black")
            with patch.object(orientation, "_session", None):
                for quarter in range(4):
                    with self.subTest(clockwise=quarter*90):
                        pixels = np.ascontiguousarray(np.rot90(np.asarray(upright), -quarter))
                        with Image.fromarray(pixels) as source, orientation.upright_photo(source) as result:
                            np.testing.assert_array_equal(np.asarray(result), np.asarray(upright))


if __name__ == "__main__":
    unittest.main()

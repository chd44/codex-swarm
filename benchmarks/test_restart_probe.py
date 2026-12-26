import unittest
from restart_probe import validate


class RestartChecks(unittest.TestCase):
    def test_boundary(self):
        first = dict(pid=10, loaded={}, saved={'counter': 8})
        second = dict(pid=11, loaded={'counter': 8}, saved={'counter': 12})
        validate(first, second, {'counter': 8}, {'counter': 12})
        for change in [dict(pid=10), dict(pid=None), dict(loaded={}),
                       dict(loaded={'counter': 7}), dict(saved={'counter': 9})]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                validate(first, dict(second, **change), {'counter': 8}, {'counter': 12})
        with self.assertRaises(ValueError):
            validate(first, second, {'counter': 7}, {'counter': 12})


if __name__ == '__main__':
    unittest.main()

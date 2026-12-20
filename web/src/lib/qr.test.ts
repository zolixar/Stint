import { expect, test } from "vitest";

import { qrPath } from "./qr";

test("merges runs and leaves the quiet zone", () => {
  expect(qrPath(["110", "001", "000"])).toEqual({
    size: 11,
    d: "M4 4h2v1h-2zM6 5h1v1h-1z",
  });
});

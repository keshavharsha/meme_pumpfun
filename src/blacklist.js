const fs = require("fs");
const path = require("path");

function loadBlacklist(blacklistPath) {
  const absolute = path.resolve(blacklistPath);
  if (!fs.existsSync(absolute)) {
    return new Set();
  }

  try {
    const data = JSON.parse(fs.readFileSync(absolute, "utf8"));
    if (!Array.isArray(data)) return new Set();
    return new Set(data.map((w) => String(w).trim()).filter(Boolean));
  } catch (error) {
    console.error(`[blacklist] Failed to read ${absolute}:`, error.message);
    return new Set();
  }
}

module.exports = { loadBlacklist };

const fs = require("fs");
const path = require("path");

class EventDb {
  constructor(dbPath) {
    this.dbPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    if (!fs.existsSync(this.dbPath)) fs.writeFileSync(this.dbPath, "");
  }

  insert(event) {
    const row = JSON.stringify({ ts: new Date().toISOString(), ...event });
    fs.appendFileSync(this.dbPath, `${row}\n`);
  }
}

module.exports = { EventDb };

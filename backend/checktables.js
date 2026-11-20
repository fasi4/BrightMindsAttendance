const db = require('./db');

db.query('SHOW TABLES')
  .then(([rows]) => {
    console.log(rows);
    process.exit();
  })
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
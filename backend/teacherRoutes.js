
const express = require("express");
const bcrypt = require("bcryptjs");
const router = express.Router();

const db = require("./db");
const {
  authenticateToken,
  requireAdmin
} = require("./authMiddleware");

// Only administrators can manage teacher accounts
router.use(authenticateToken, requireAdmin);

// Get all teachers and their assigned classes
router.get("/", async (req, res) => {
  try {
    const [teachers] = await db.execute(`
      SELECT
        users.id,
        users.username,
        users.created_at,
        GROUP_CONCAT(
          teacher_classes.class_name
          ORDER BY teacher_classes.class_name
          SEPARATOR ', '
        ) AS assigned_classes
      FROM users
      LEFT JOIN teacher_classes
        ON users.id = teacher_classes.teacher_id
      WHERE users.role = 'teacher'
      GROUP BY users.id, users.username, users.created_at
      ORDER BY users.id DESC
    `);

    res.json(teachers);
  } catch (error) {
    console.error("Fetch teachers error:", error);
    res.status(500).json({
      message: "Failed to retrieve teachers."
    });
  }
});

// Create a teacher account
router.post("/", async (req, res) => {
  try {
    const { username, password } = req.body;

    if (
      typeof username !== "string" ||
      !username.trim() ||
      typeof password !== "string" ||
      password.length < 8
    ) {
      return res.status(400).json({
        message: "Enter a username and a password of at least 8 characters."
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const [result] = await db.execute(
      `INSERT INTO users (username, password, role)
       VALUES (?, ?, 'teacher')`,
      [username.trim(), hashedPassword]
    );

    res.status(201).json({
      message: "Teacher account created successfully.",
      teacherId: result.insertId
    });

  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        message: "That username is already in use."
      });
    }

    console.error("Create teacher error:", error);
    res.status(500).json({
      message: "Failed to create teacher account."
    });
  }
});

// Assign a class to a teacher
router.post("/:teacherId/classes", async (req, res) => {
  try {
    const teacherId = Number(req.params.teacherId);
    const { class_name } = req.body;

    if (
      !Number.isInteger(teacherId) ||
      teacherId <= 0 ||
      typeof class_name !== "string" ||
      !class_name.trim()
    ) {
      return res.status(400).json({
        message: "Provide a valid teacher ID and class name."
      });
    }

    const [teachers] = await db.execute(
      "SELECT id FROM users WHERE id = ? AND role = 'teacher'",
      [teacherId]
    );

    if (teachers.length === 0) {
      return res.status(404).json({
        message: "Teacher not found."
      });
    }

    const [classes] = await db.execute(
      "SELECT DISTINCT class_name FROM students WHERE class_name = ?",
      [class_name.trim()]
    );

    if (classes.length === 0) {
      return res.status(404).json({
        message: "No students were found in that class."
      });
    }

    await db.execute(
      `INSERT INTO teacher_classes (teacher_id, class_name)
       VALUES (?, ?)`,
      [teacherId, class_name.trim()]
    );

    res.status(201).json({
      message: "Class assigned successfully."
    });

  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        message: "This class is already assigned to the teacher."
      });
    }

    console.error("Assign class error:", error);
    res.status(500).json({
      message: "Failed to assign class."
    });
  }
});

// Edit teacher username, assigned classes and optionally password
router.put("/:teacherId", async (req, res) => {
  let connection;

  try {
    const teacherId = Number(req.params.teacherId);
    const { username, class_names, password } = req.body;

    if (!Number.isInteger(teacherId) || teacherId <= 0) {
      return res.status(400).json({
        message: "Invalid teacher ID."
      });
    }

    if (typeof username !== "string" || !username.trim()) {
      return res.status(400).json({
        message: "Please provide a valid username."
      });
    }

    if (
      !Array.isArray(class_names) ||
      class_names.length === 0 ||
      class_names.some(
        name => typeof name !== "string" || !name.trim()
      )
    ) {
      return res.status(400).json({
        message: "Please assign at least one valid class."
      });
    }

    if (
      password !== undefined &&
      password !== "" &&
      (typeof password !== "string" || password.length < 8)
    ) {
      return res.status(400).json({
        message: "A new password must contain at least 8 characters."
      });
    }

    const uniqueClasses = [
      ...new Set(class_names.map(name => name.trim()))
    ];

    const [teachers] = await db.execute(
      "SELECT id FROM users WHERE id = ? AND role = 'teacher'",
      [teacherId]
    );

    if (teachers.length === 0) {
      return res.status(404).json({
        message: "Teacher not found."
      });
    }

    // Check that the requested classes exist and have active students
    const placeholders = uniqueClasses.map(() => "?").join(", ");

    const [validClasses] = await db.execute(
      `SELECT DISTINCT class_name
       FROM students
       WHERE is_archived = 0
         AND class_name IN (${placeholders})`,
      uniqueClasses
    );

    if (validClasses.length !== uniqueClasses.length) {
      return res.status(400).json({
        message: "One or more selected classes do not have active students."
      });
    }

    connection = await db.getConnection();
    await connection.beginTransaction();

    // Update username and password only if a new password was provided
    if (password && password.trim()) {
      const hashedPassword = await bcrypt.hash(password, 10);

      await connection.execute(
        `UPDATE users
         SET username = ?, password = ?
         WHERE id = ? AND role = 'teacher'`,
        [username.trim(), hashedPassword, teacherId]
      );
    } else {
      await connection.execute(
        `UPDATE users
         SET username = ?
         WHERE id = ? AND role = 'teacher'`,
        [username.trim(), teacherId]
      );
    }

    // Replace the teacher's previous class assignments
    await connection.execute(
      "DELETE FROM teacher_classes WHERE teacher_id = ?",
      [teacherId]
    );

    for (const className of uniqueClasses) {
      await connection.execute(
        `INSERT INTO teacher_classes (teacher_id, class_name)
         VALUES (?, ?)`,
        [teacherId, className]
      );
    }

    await connection.commit();

    res.json({
      message: "Teacher details updated successfully."
    });

  } catch (error) {
    if (connection) {
      await connection.rollback();
    }

    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        message: "That username is already in use."
      });
    }

    console.error("Update teacher error:", error);
    res.status(500).json({
      message: "Failed to update teacher details."
    });

  } finally {
    if (connection) {
      connection.release();
    }
  }
});

// Delete a teacher account
router.delete("/:teacherId", async (req, res) => {
  try {
    const teacherId = Number(req.params.teacherId);

    if (!Number.isInteger(teacherId) || teacherId <= 0) {
      return res.status(400).json({
        message: "Invalid teacher ID."
      });
    }

    const [result] = await db.execute(
      "DELETE FROM users WHERE id = ? AND role = 'teacher'",
      [teacherId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        message: "Teacher not found."
      });
    }

    res.json({
      message: "Teacher account deleted successfully."
    });

  } catch (error) {
    console.error("Delete teacher error:", error);
    res.status(500).json({
      message: "Failed to delete teacher."
    });
  }
});

module.exports = router;

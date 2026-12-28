# Elite Mock Test — Test-Day Runbook

Operational guide for teachers and coordinators running live tests.

---

## 1. Day Before the Test

- [ ] **Prepare Your Student List**:
  - Open **Teacher Portal -> Students -> Upload List** (`.csv` or `.xlsx` with columns `roll_no, name, email, batch`).
  - Double-check email addresses so scorecards deliver smoothly.
  - Default student password is their roll number.
- [ ] **Create the Test & Upload Questions**:
  - Open **Tests -> New Test**.
  - Choose the test type (**Multiple Choice**, **Speaking**, **Choose & Explain**, **Typing Test**, or **Mixed**) and download the ready-made sample sheet if needed.
  - Upload your `.xlsx` question sheet and set:
    - Duration (minutes) and Questions per Student (leave blank to show all).
    - Timing Rule: **Same End Time** (everyone stops together) or **Full Time for Everyone**.
    - Optional: Batch filter, late-join cutoff, and **Keep Students on the Test Screen**.
  - Click **Preview Questions** to review prompts, answers, rubrics, and edit or delete individual questions.
- [ ] **Send a Test Email**:
  - Open **Email Reports -> Send a Test Email** and confirm it arrives in your inbox.
- [ ] **Quick Rehearsal & Backup**:
  - Have 2–3 devices sign in and run a quick check (include Google Chrome mic check if using speaking questions).
  - Run `./scripts/backup.sh` for a clean snapshot.

---

## 2. Before Starting

- [ ] Confirm services are healthy (`docker compose ps` if self-hosting with Docker).
- [ ] Open `http://<SERVER_IP>/admin` on the teacher device.
- [ ] Ask students to sign in early at `http://<SERVER_IP>`. They will see **"No Test Right Now — Waiting for your teacher to start..."**.

---

## 3. Starting the Test

- [ ] Click **Launch Test** on **Tests**.
- [ ] Within 10 seconds, every student screen updates automatically to show **I'm Ready — Start Test** (no refresh needed).
- [ ] Students taking speaking tests complete the quick microphone check first.
- [ ] Open **Live Watch** to track:
  - Students joined vs. not yet joined.
  - Answer progress bars and live scores.
  - **Screen Lock** / **Left Window** counters.

---

## 4. During the Test

- [ ] **Internet Drop on a Student Device**:
  - Answers stay saved on the student's device and send automatically once back online.
  - Students see a clear status indicator (`Saved`, `Saving...`, or `No internet (saved on device)`).
- [ ] **Tab-Leave Reminders**:
  - Students receive a visible reminder banner (`Reminder 1 of 3`, etc.) if they leave the test page.
- [ ] **Device Switch**:
  - Move the student to a spare computer and sign in with the same roll number (the old session signs out automatically).
  - Click **Continue Test** to resume with the same questions and saved answers.
- [ ] **Adding Extra Time**:
  - Click **Extend Time** (`+5m`, `+10m`, `+15m`, `+30m`) from **Tests** or **Live Watch**. Active timers update immediately.
- [ ] **Resetting a Student Attempt**:
  - Only use **Reset** in **Live Watch** for confirmed device issues — it clears saved answers so the student can start over.

---

## 5. Ending the Test & Sharing Results

- [ ] When time ends or when you click **End Test**, remaining students are submitted automatically.
- [ ] **If the test has speaking questions**:
  - Open **Speaking Review**, click **Start Scoring** (or use **Auto-Review Answers**).
  - Click any student row to listen to recordings, adjust marks if needed, and click **Confirm** (or **Approve Clean** for unflagged responses).
  - Optional: click **Delete Audio Files** after grading to free up storage (written answers and scores are kept).
- [ ] Open **Results & Insights**:
  - Check pass rate, average score, topic heatmap, and weakest topics.
  - Click **Export Excel** for department records.
- [ ] Open **Email Reports**:
  - Click **Publish & Send All** (or select specific students).
  - Watch live delivery status and click **Retry Failed** if any bounce temporarily.
- [ ] Run a post-test backup: `./scripts/backup.sh`.

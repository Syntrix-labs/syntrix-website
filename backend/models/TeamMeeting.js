const mongoose = require('mongoose');
const { startsAtOf, endsAtOf } = require('../utils/meetingTime');

const teamMeetingSchema = new mongoose.Schema({
  title: { type: String, required: true },
  // The date + time as picked, in `timezone` (e.g. "2026-11-05", "18:30").
  date: { type: String, required: true },
  time: { type: String, required: true },
  timezone: { type: String, default: 'Asia/Kolkata' },
  duration: { type: Number, default: 30 }, // minutes
  agenda: { type: String },
  // Emails of who's invited. Empty = the whole team.
  attendees: [{ type: String }],
  link: { type: String },
  // Google Calendar event that holds the auto-created Meet link.
  googleEventId: String,
  createdBy: {
    name: String,
    email: String
  },
  // When the "starts in 15 min" push went out (reset when it's moved).
  reminderPushAt: Date
}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

teamMeetingSchema.virtual('startsAt').get(function () {
  return startsAtOf(this);
});
teamMeetingSchema.virtual('endsAt').get(function () {
  return endsAtOf(this);
});

module.exports = mongoose.model('TeamMeeting', teamMeetingSchema);

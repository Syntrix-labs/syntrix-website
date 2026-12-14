const mongoose = require('mongoose');
const { startsAtOf, endsAtOf, DEFAULT_DURATION } = require('../utils/meetingTime');

const meetingSchema = new mongoose.Schema({
  client: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  title: { type: String, default: 'Client consultation' },
  // The date + time as picked, in `timezone` (e.g. "2026-11-05", "18:30").
  date: { type: String, required: true },
  time: { type: String, required: true },
  timezone: { type: String, default: 'Asia/Kolkata' },
  duration: { type: Number, default: DEFAULT_DURATION }, // minutes
  status: { type: String, enum: ['Requested', 'Confirmed', 'Completed', 'Cancelled'], default: 'Requested' },
  meetingLink: String,
  meetingPlatform: { type: String, enum: ['Google Meet', 'Zoom', 'Phone', 'Other'], default: 'Google Meet' },
  notes: String,
  // Emails of team members the admin invited to join this client meeting.
  // Admins can always join; these are the additional staff who can see it.
  assignees: [{ type: String }],
  // Anyone else (by email) the admin invited to join — they get their own
  // invite email and are added to the Google Meet as guests.
  guests: [{ type: String }],
  confirmedAt: Date,
  // Google Calendar event that holds the auto-created Meet link.
  googleEventId: String,
  cancelledBy: { type: String, enum: ['client', 'staff'] },
  cancelReason: String,
  // When the "starts soon" push / "starts in an hour" email went out (reset on reschedule).
  reminders: {
    pushAt: Date,
    emailAt: Date
  }
}, {
  timestamps: true,
  // startsAt / endsAt (real instants) are sent to the browser so every
  // screen shows the right time in the viewer's own timezone.
  toJSON: { virtuals: true, id: false },
  toObject: { virtuals: true, id: false }
});

meetingSchema.virtual('startsAt').get(function () {
  return startsAtOf(this);
});
meetingSchema.virtual('endsAt').get(function () {
  return endsAtOf(this);
});

module.exports = mongoose.model('Meeting', meetingSchema);

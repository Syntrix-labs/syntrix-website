const mongoose = require('mongoose');

/** Connected outside services (e.g. the Google Calendar that makes Meet links). One row per service. */
const integrationSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true }, // 'google-calendar'
  email: String, // which account is connected
  secret: String, // encrypted refresh token
  connectedBy: String,
  connectedAt: Date,
  lastError: String
}, { timestamps: true });

module.exports = mongoose.model('Integration', integrationSchema);

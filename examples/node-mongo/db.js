// The connection string comes from the environment, as the generated pipeline sets it.
const { MongoClient } = require('mongodb');

module.exports = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017/app', { serverSelectionTimeoutMS: 5000 });

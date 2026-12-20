const session = require('express-session');
const KnexSessionStore = require('connect-session-knex')(session);
const config = require('./config');
const { Knex } = require('../service/database');
const Log = require('./log');

let middleware;

async function initialize() {
	try {
		// A store whose startup query failed keeps the rejected promise.
		// Create a fresh store on each attempt, before accepting sessions.
		const store = new KnexSessionStore({ knex: Knex });
		await store.ready;
		middleware = session({
			secret: config.get('session.secret'),
			resave: false,
			saveUninitialized: true,
			store,
			cookie: config.get('session.cookie')
		});
	} catch (err) {
		Log.warn('Session store initialization failed, retrying in 5 seconds: ' + err.message);
		setTimeout(initialize, 5000).unref();
	}
}

initialize();

module.exports = {
	isInitialized: () => Boolean(middleware),
	handle(req, res, next) {
		if (!middleware) return res.sendStatus(503);
		return middleware(req, res, next);
	}
};

const { expect } = require('chai');
const axios = require('axios');
const moment = require('moment');
const puppeteer = require('puppeteer');
const sinon = require('sinon');

const { mockDatabase } = require('../../mock');
const { Knex } = require('../../../api/service/database');
const geocoder = require('../../../api/service/geocoder');
const osmGeocoder = require('../../../api/service/osm_geocoder');
const { crawlTrees } = require('../../../api/lib/trees/tree_crawler');

describe('Tree crawler', function() {
	const tables = ['tree_permit'];

	const row = (licenseId, zoneName, cityName) => ({
		licenseId,
		zoneName,
		cityName,
		treeName: 'זית אירופי',
		unproot: 1,
		copying: 0,
		conservation: 0,
		approvedDate: moment().format('YYYY-MM-DDTHH:mm:ss'),
		appealLastDate: moment().add(14, 'days').format('YYYY-MM-DDTHH:mm:ss'),
		expandRows: [{ street: 'הרצל 5', block: '1', parcel: '2', requestReason: 'עץ מת', approvedBy: 'פקיד - שם' }]
	});

	const publish = rows => {
		const result = { result: rows, pagination: { totalPages: 1, totalCount: rows.length } };
		global.fetch.resolves({ ok: true, status: 200, json: async () => result });
	};

	beforeEach(async function() {
		await mockDatabase.createTables(tables);

		const page = {
			evaluateOnNewDocument: async () => {},
			setUserAgent: async () => {},
			setExtraHTTPHeaders: async () => {},
			goto: async () => {},
			evaluate: (func, ...args) => func(...args)
		};
		sinon.stub(puppeteer, 'launch').resolves({ newPage: async () => page, close: async () => {} });
		sinon.stub(global, 'fetch');
		sinon.stub(axios, 'get').resolves({});
		sinon.stub(geocoder, 'gushHelkaToPolygon').resolves(null);
		sinon.stub(osmGeocoder, 'getGeocode').resolves({ longitude: 34.8, latitude: 32.1 });
	});

	afterEach(async function() {
		sinon.restore();
		await mockDatabase.dropTables(tables);
	});

	it('should save the permits of every office once', async function() {
		const rows = [
			row(1010001, 'תל אביב (ישוב)', 'תל אביב -יפו'),
			row(1010002, 'נתניה (ישוב)', 'נתניה'),
			row(1010003, 'תל אביב (ישוב)', null)
		];
		publish(rows);
		expect(await crawlTrees('yeela')).to.equal(3);

		// the next crawl finds the same permits, and a new one
		publish([...rows, row(1010004, 'נתניה (ישוב)', 'נתניה')]);
		expect(await crawlTrees('yeela')).to.equal(1);

		const permits = await Knex('tree_permit').select('permit_number', 'place', 'trees_per_permit').orderBy('permit_number');
		expect(permits.map(permit => [permit.permit_number, permit.place])).to.eql([
			['1010001', 'תל אביב-יפו'],
			['1010002', 'נתניה'],
			['1010003', 'תל אביב-יפו'],
			['1010004', 'נתניה']
		]);
		expect(JSON.parse(permits[0].trees_per_permit)).to.eql({ 'כריתה': { 'זית אירופי': 1 } });
	});
});

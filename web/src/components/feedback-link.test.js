import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEEDBACK_TITLE, feedbackUrl } from './feedback-link.js';

test('the feedback link opens a new issue with the page address and data version, all encoded', () => {
  const page = 'https://primeradiant.zenus.systems/#aoi=bbox:1,2,3,4&name=S%C3%A3o%20Paulo&view=calendar';
  const url = new URL(feedbackUrl({ page, dataVersion: '202612090341' }));
  assert.equal(url.origin + url.pathname, 'https://github.com/Guillhermm/prime-radiant/issues/new');
  assert.equal(url.hash, '', 'the page hash stays inside the body');
  assert.deepEqual([...url.searchParams.keys()], ['title', 'body']);
  assert.equal(url.searchParams.get('title'), FEEDBACK_TITLE);
  assert.equal(url.searchParams.get('body'), `What happened, or what is missing?\n\n\nPage: ${page}\nData version: 202612090341`);
});

test('without a manifest the body says no data version was loaded', () => {
  assert.match(new URL(feedbackUrl({ page: 'http://x/' })).searchParams.get('body'), /Data version: none loaded$/);
});

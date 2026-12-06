'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const direct = require('../lib/directDownloader');
const universal = require('../commands/download');

test('direct downloader accepts the supported platform families', () => {
    for (const url of [
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'https://www.tiktok.com/@creator/video/123',
        'https://www.instagram.com/reel/example/',
        'https://vimeo.com/123',
        'https://soundcloud.com/artist/track',
        'https://www.twitch.tv/videos/123',
        'https://t.me/channel/123',
        'https://bsky.app/profile/user/post/abc',
        'https://www.dailymotion.com/video/abc'
    ]) assert.equal(direct.isSupportedDirectUrl(url), true, url);
});

test('direct downloader rejects unsafe or unrelated URLs', () => {
    assert.equal(direct.isSupportedDirectUrl('javascript:alert(1)'), false);
    assert.equal(direct.isSupportedDirectUrl('file:///etc/passwd'), false);
    assert.equal(direct.isSupportedDirectUrl('https://example.com/video.mp4'), false);
    assert.equal(universal.isSupportedDirectUrl('https://www.linkedin.com/posts/user-activity-123'), true);
});

test('direct downloader identifies media MIME types and safe filenames', () => {
    assert.equal(direct.mediaKind('video/mp4', 'source.bin'), 'video');
    assert.equal(direct.mediaKind('audio/mpeg', 'source.bin'), 'audio');
    assert.equal(direct.mediaKind('application/octet-stream', 'photo.webp'), 'image');
    assert.equal(direct.filenameFromHeaders({ 'content-disposition': "attachment; filename*=UTF-8''my%20video.mp4" }, 'auto'), 'my video.mp4');
    assert.match(direct.filenameFromHeaders({}, 'mp3'), /\.mp3$/);
});

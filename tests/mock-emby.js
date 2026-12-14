'use strict';

// MV3 extension pages only run scripts loaded from packaged files.
window.__embyMultiWindowTestMode = true;
window.Emby = {
    importModule: function () {
        return Promise.reject(new Error('Playback modules are not used by this test.'));
    }
};
window.ApiClient = {
    getPlaybackInfo: function () {},
    isLoggedIn: function () { return true; }
};
window.addEventListener('load', function () {
    document.querySelector('.itemView').dispatchEvent(new CustomEvent('itemshow', {
        bubbles: true,
        detail: {
            item: {
                Id: 'mock-video',
                Name: 'Mock Video',
                Type: 'Movie',
                MediaType: 'Video',
                UserData: {PlaybackPositionTicks: 0}
            }
        }
    }));
});

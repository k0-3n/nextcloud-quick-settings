// SPDX-License-Identifier: GPL-2.0-or-later
// Checks whether the client's Nextcloud server(s) can be reached, by fetching
// each server's public status.php. Needed because the client doesn't update
// its CloudProviders status when the server goes away while it's idle.
// Only used when the tray icon (which does follow the connection) isn't there.
// No credentials are sent; the server addresses come from the client's
// settings file.
// Keep this file free of GNOME Shell imports so it can be tested with plain gjs.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

const CHECK_INTERVAL_S = 60;
const TIMEOUT_S = 10;

// The client's settings file: distribution packages and AppImage, then Flatpak
const CONFIG_FILES = [
    [GLib.get_user_config_dir(), 'Nextcloud', 'nextcloud.cfg'],
    [GLib.get_home_dir(), '.var', 'app', 'com.nextcloud.desktopclient.nextcloud',
        'config', 'Nextcloud', 'nextcloud.cfg'],
];

// The server addresses ("0\url=https://...") in the [Accounts] section
export function parseServerUrls(text) {
    const urls = [];
    let section = '';
    for (const line of text.split('\n')) {
        const header = line.match(/^\s*\[(.*)\]\s*$/);
        if (header) {
            section = header[1];
            continue;
        }
        const match = line.match(/^\s*\d+\\url=(https?:\/\/\S+?)\s*$/);
        if (section === 'Accounts' && match)
            urls.push(match[1].replace(/\/+$/, ''));
    }
    return urls;
}

async function readServerUrls() {
    for (const parts of CONFIG_FILES) {
        const file = Gio.File.new_for_path(GLib.build_filenamev(parts));
        try {
            const [bytes] = await file.load_contents_async(null);
            return parseServerUrls(new TextDecoder().decode(bytes));
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                throw e;
        }
    }
    return [];
}

export class ServerCheck {
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._session = null;
        this._cancellable = null;
        this._timerId = 0;
        this._urls = null;
        // Whether a server couldn't be reached at the last check
        this.offline = false;
    }

    get active() {
        return this._timerId !== 0;
    }

    // Checks now and then every minute
    start() {
        if (this.active)
            return;
        this._session = new Soup.Session({timeout: TIMEOUT_S, user_agent: 'Nextcloud QS'});
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, CHECK_INTERVAL_S, () => {
            this.check();
            return GLib.SOURCE_CONTINUE;
        });
        this.check();
    }

    stop() {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        this._cancellable?.cancel();
        this._cancellable = null;
        this._session?.abort();
        this._session = null;
        this._urls = null; // read the settings again next time
        this.offline = false; // no notification: the caller updates anyway
    }

    // Checks again now, e.g. after a network change
    check() {
        if (!this.active || this._cancellable)
            return; // stopped, or a check is running
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        this._check(cancellable).then(offline => {
            if (cancellable.is_cancelled())
                return;
            this._cancellable = null;
            if (offline !== null)
                this._set(offline);
        }).catch(e => {
            if (cancellable.is_cancelled())
                return;
            this._cancellable = null;
            console.debug(`Nextcloud QS: server check failed: ${e.message}`);
        });
    }

    _set(offline) {
        if (this.offline === offline)
            return;
        this.offline = offline;
        this._onChanged();
    }

    // true: a server can't be reached; false: all can; null: can't tell
    async _check(cancellable) {
        this._urls ??= await readServerUrls();
        if (this._urls.length === 0)
            return null;
        const results = await Promise.all(this._urls.map(url => this._reachable(url, cancellable)));
        if (results.includes(false))
            return true;
        return results.includes(null) ? null : false;
    }

    // true: the server answers and isn't in maintenance; false: it doesn't;
    // null: can't tell (a certificate the client may have accepted, but not
    // the system)
    async _reachable(url, cancellable) {
        const message = Soup.Message.new('GET', `${url}/status.php`);
        if (!message)
            return null;
        try {
            const bytes = await this._session.send_and_read_async(message,
                GLib.PRIORITY_DEFAULT, cancellable);
            if (message.get_status() !== Soup.Status.OK)
                return false;
            const status = JSON.parse(new TextDecoder().decode(bytes.toArray()));
            return status.installed !== false && status.maintenance !== true;
        } catch (e) {
            if (e instanceof GLib.Error) {
                if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    throw e;
                if (e.domain === Gio.tls_error_quark())
                    return null;
            }
            // No connection, a timeout, or not a status page (bad JSON)
            return false;
        }
    }
}

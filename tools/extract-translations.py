#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Collect strings of the Nextcloud client in every language from its Qt
translation files (translations/client_*.ts in
https://github.com/nextcloud/desktop) and print them as JSON:
- pause/resume: the tray menu's "Pause sync" / "Resume sync" labels
- connected/offline: the account states that start the CloudProviders status
  text ("Connected - Success", "Network error - Syncing", ...)

Usage: extract-translations.py <nextcloud-desktop>/translations > translations.json
"""
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

# (context, source string) -> kind
SOURCES = {
    ('OCC::Systray', 'Pause sync'): 'pause',
    ('OCC::Systray', 'Pause sync for all'): 'pause',
    ('OCC::Systray', 'Resume sync'): 'resume',
    ('OCC::Systray', 'Resume sync for all'): 'resume',
    ('OCC::AccountState', 'Connected'): 'connected',
}
# Every other account state (AccountState::stateString in src/gui/accountstate.cpp)
for state in ['Signed out', 'Disconnected', 'Service unavailable', 'Maintenance mode',
              'Redirect detected', 'Network error', 'Configuration error',
              'Asking Credentials', 'Need the user to accept the terms of service',
              'Unknown account state']:
    SOURCES[('OCC::AccountState', state)] = 'offline'
KINDS = ['pause', 'resume', 'connected', 'offline']
# Pairs of kinds that must not share a string
EXCLUSIVE = [('pause', 'resume'), ('connected', 'offline')]
SKIP_TYPES = {'unfinished', 'obsolete', 'vanished'}


def clean(label):
    # Qt marks the keyboard accelerator with "&" ("&&" is a literal "&")
    return label.replace('&&', '\0').replace('&', '').replace('\0', '&').strip()


def main(ts_dir):
    files = sorted(Path(ts_dir).glob('client_*.ts'))
    if not files:
        sys.exit(f'No client_*.ts files in {ts_dir}')

    labels = {kind: set() for kind in KINDS}
    for (_context, source), kind in SOURCES.items():
        labels[kind].add(source)

    for path in files:
        root = ET.parse(path).getroot()
        for context in root.iter('context'):
            name = context.findtext('name')
            for message in context.iter('message'):
                kind = SOURCES.get((name, message.findtext('source')))
                translation = message.find('translation')
                if kind is None or translation is None:
                    continue
                if translation.get('type') in SKIP_TYPES or not translation.text:
                    continue
                labels[kind].add(clean(translation.text))

    for kind in labels:
        labels[kind].discard('')
    for a, b in EXCLUSIVE:
        if labels[a] & labels[b]:
            sys.exit(f'Same string for {a} and {b}: {labels[a] & labels[b]}')

    json.dump({kind: sorted(values) for kind, values in labels.items()},
              sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write('\n')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__.strip())
    main(sys.argv[1])

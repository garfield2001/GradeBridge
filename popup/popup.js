document.addEventListener('DOMContentLoaded', () => {
    const fillButton = document.getElementById('fillBtn');
    const input = document.getElementById('gradeData');
    const status = document.getElementById('status');
    const rowCount = document.getElementById('rowCount');
    if (!fillButton || !input || !status) return;
    const originalButton = fillButton.innerHTML;

    input.addEventListener('input', () => {
        const count = input.value.split(/\r?\n/).filter(line => line.trim()).length;
        if (rowCount) rowCount.textContent = `${count} student${count === 1 ? '' : 's'} detected`;
    });

    fillButton.addEventListener('click', async () => {
        const rows = parseGrades(input.value);
        if (rows.error) return show(rows.error, 'error');

        let tab;
        let attached = false;
        setBusy(true);
        show(`Preparing ${rows.data.length} student rows…`, 'working');
        try {
            [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (!tab?.id || !tab.url?.includes('rmmcmain.com')) {
                throw new Error('Open the RMMC grading page first.');
            }

            show('Reading the grade table…', 'working');
            const [targetResult] = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: collectGradeTargets,
                args: [rows.data]
            });
            const targets = targetResult?.result;
            if (!targets?.success) throw new Error(targets?.error || 'Could not read the grade table.');

            show('Connected. Starting grade entry…', 'working');
            await chrome.debugger.attach({ tabId: tab.id }, '1.3');
            attached = true;
            let changed = 0;
            for (let index = 0; index < rows.data.length; index++) {
                show(`Editing row ${index + 1} of ${rows.data.length}…`, 'working');
                const target = await readRowTarget(tab.id, index, rows.data[index]);
                if (!target?.success) {
                    throw new Error(`Could not locate the grade row ${index + 1}.`);
                }
                await editRow(tab.id, target.x, target.y, target.values);
                await delay(180);
            }
            show('Checking that all grade values were committed…', 'working');
            let mismatches = await readMismatches(tab.id, rows.data);
            for (let index = 0; index < mismatches.length; index++) {
                const mismatch = mismatches[index];
                show(`Correcting cell ${index + 1} of ${mismatches.length} (${mismatch.column}, row ${mismatch.row})…`, 'working');
                const target = await readCellTarget(tab.id, mismatch.row - 1, mismatch.gradeIndex);
                if (!target?.success) {
                    throw new Error(`Could not locate ${mismatch.column} for row ${mismatch.row}.`);
                }
                await editCell(tab.id, target.x, target.y, mismatch.value);
            }
            show('Running final verification…', 'working');
            mismatches = await readMismatches(tab.id, rows.data);
            if (mismatches.length) {
                const first = mismatches[0];
                throw new Error(`Could not verify ${first.column} for row ${first.row}.`);
            }
            changed = rows.data.reduce(
                (total, row) => total + row.slice(0, 3).filter(value => String(value ?? '').trim() !== '').length,
                0
            );
            await chrome.debugger.detach({ tabId: tab.id });
            attached = false;
            show(`Success! Updated ${changed} grade cells.`, 'success');
        } catch (error) {
            if (attached && tab?.id) {
                try { await chrome.debugger.detach({ tabId: tab.id }); } catch (_) { }
            }
            show(`Stopped: ${error.message}`, 'error');
        } finally {
            setBusy(false);
        }
    });

    function setBusy(isBusy) {
        fillButton.disabled = isBusy;
        input.disabled = isBusy;
        fillButton.innerHTML = isBusy ? 'Working…' : originalButton;
        fillButton.setAttribute('aria-busy', String(isBusy));
    }

    function show(message, type) {
        status.textContent = message;
        status.className = type;
        status.classList.remove('hidden');
    }

    function parseGrades(raw) {
        const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        if (!lines.length) return { error: 'Please paste the grades first.' };
        const data = lines.map(line => line.includes('|')
            ? line.replace(/^\|\s*|\s*\|$/g, '').split('|').map(value => value.trim())
            : line.split('\t').map(value => value.trim())
        ).filter(row => !row.every(value => /^:?-{1,}:?$/.test(value)));
        if (!data.length || data.some(row => row.length < 3)) return { error: 'Each row needs Prelim, Midterm, and Final values.' };
        return { data };
    }

    async function editRow(tabId, x, y, values) {
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
            type: 'mousePressed', x, y, button: 'left', clickCount: 2
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
            type: 'mouseReleased', x, y, button: 'left', clickCount: 2
        });
        await delay(120);
        for (let index = 0; index < values.length; index++) {
            const value = String(values[index] ?? '').trim();
            if (value !== '') {
                await selectAll(tabId);
                await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
                    type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8
                });
                await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
                    type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8
                });
                await typeText(tabId, value);
            }
            const isFinal = index === values.length - 1;
            if (!isFinal) {
                await pressKey(tabId, 'Tab', 9);
            } else {
                // A real click commits the editor without triggering the
                // portal's Enter-to-next-row navigation.
                await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
                    type: 'mousePressed', x, y, button: 'left', clickCount: 1
                });
                await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
                    type: 'mouseReleased', x, y, button: 'left', clickCount: 1
                });
            }
            // Give the portal time to accept the edit and update its save state.
            await delay(isFinal ? 650 : 350);
        }
    }

    async function editCell(tabId, x, y, value) {
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
            type: 'mousePressed', x, y, button: 'left', clickCount: 2
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
            type: 'mouseReleased', x, y, button: 'left', clickCount: 2
        });
        await delay(140);
        await selectAll(tabId);
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
            type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
            type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8
        });
        await typeText(tabId, value);
        await delay(200);
        // Commit with a click instead of Enter so the grid does not jump to
        // another row after a retry.
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
            type: 'mousePressed', x, y, button: 'left', clickCount: 1
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
            type: 'mouseReleased', x, y, button: 'left', clickCount: 1
        });
        await delay(650);
    }

    async function readMismatches(tabId, data) {
        const result = await chrome.scripting.executeScript({
            target: { tabId },
            func: verifyGradeTargets,
            args: [data]
        });
        return result?.[0]?.result || [];
    }

    async function readRowTarget(tabId, rowIndex, values) {
        const result = await chrome.scripting.executeScript({
            target: { tabId },
            func: prepareGradeTarget,
            args: [rowIndex, values]
        });
        return result?.[0]?.result;
    }

    async function readCellTarget(tabId, rowIndex, gradeIndex) {
        const result = await chrome.scripting.executeScript({
            target: { tabId },
            func: prepareGradeTarget,
            args: [rowIndex, null, gradeIndex]
        });
        return result?.[0]?.result;
    }

    async function selectAll(tabId) {
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
            type: 'keyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
            type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
            type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
            type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17
        });
    }

    async function pressKey(tabId, key, windowsVirtualKeyCode) {
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
            type: 'keyDown', key, code: key, windowsVirtualKeyCode
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
            type: 'keyUp', key, code: key, windowsVirtualKeyCode
        });
    }

    async function typeText(tabId, value) {
        for (const character of String(value)) {
            const isDigit = /^\d$/.test(character);
            const code = isDigit ? `Digit${character}` : undefined;
            const keyCode = isDigit ? Number(character) + 48 : undefined;
            await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
                type: 'keyDown',
                key: character,
                code,
                text: character,
                unmodifiedText: character,
                windowsVirtualKeyCode: keyCode
            });
            await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
                type: 'keyUp', key: character, code, windowsVirtualKeyCode: keyCode
            });
            await delay(70);
        }
    }

    function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
});

function collectGradeTargets(data) {
    const container = document.querySelector('#editFinalGradeModalData');
    const table = container?.querySelector('.ht_master table.htCore');
    if (!container || !table) return { success: false, error: 'Could not find the open grade-entry modal.' };
    const headers = [...(table.querySelector('thead tr')?.children || [])].map(cell => cell.textContent.trim().toLowerCase());
    const aliases = [['prelim grade', 'prelim'], ['midterm grade', 'midterm'], ['final grade', 'final']];
    const columns = aliases.map(names => names.map(name => headers.indexOf(name)).find(index => index >= 0));
    if (columns.some(index => index === undefined)) return { success: false, error: 'Could not locate Prelim, Midterm, and Final columns.' };
    const studentRows = [...table.querySelectorAll('tbody tr')].filter(row => row.querySelector('.eg-student-no'));
    if (studentRows.length < data.length) return { success: false, error: 'Could not locate enough student rows.' };
    return { success: true, rowCount: studentRows.length, columns };
}

function prepareGradeTarget(dataRowIndex, values, gradeIndex = 0) {
    const container = document.querySelector('#editFinalGradeModalData');
    const table = container?.querySelector('.ht_master table.htCore');
    if (!container || !table) return { error: 'Could not find the open grade-entry modal.' };
    const headers = [...(table.querySelector('thead tr')?.children || [])].map(cell => cell.textContent.trim().toLowerCase());
    const aliases = [['prelim grade', 'prelim'], ['midterm grade', 'midterm'], ['final grade', 'final']];
    const columns = aliases.map(names => names.map(name => headers.indexOf(name)).find(index => index >= 0));
    const rows = [...table.querySelectorAll('tbody tr')].filter(row => row.querySelector('.eg-student-no'));
    const row = rows[dataRowIndex];
    const column = columns[gradeIndex];
    const cell = row?.children[column];
    if (!cell || column === undefined) return { error: 'Could not locate the requested grade cell.' };
    cell.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
    const rect = cell.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { error: 'The requested grade cell is not visible.' };
    const target = { success: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    if (Array.isArray(values)) {
        target.values = values.slice(0, 3).map(value => String(value ?? '').trim());
    }
    return target;
}

function verifyGradeTargets(data) {
    const container = document.querySelector('#editFinalGradeModalData');
    const table = container?.querySelector('.ht_master table.htCore');
    if (!table) return [{ row: 1, column: 'Prelim', value: '' }];
    const headers = [...(table.querySelector('thead tr')?.children || [])].map(cell => cell.textContent.trim().toLowerCase());
    const aliases = [['prelim grade', 'prelim'], ['midterm grade', 'midterm'], ['final grade', 'final']];
    const columns = aliases.map(names => names.map(name => headers.indexOf(name)).find(index => index >= 0));
    const rows = [...table.querySelectorAll('tbody tr')].filter(row => row.querySelector('.eg-student-no'));
    const mismatches = [];
    const sameGrade = (actual, expected) => {
        const a = actual.trim();
        const e = expected.trim();
        if (a === e || a === `${e}.00`) return true;
        const an = Number(a);
        const en = Number(e);
        return Number.isFinite(an) && Number.isFinite(en) && an === en;
    };
    for (let rowIndex = 0; rowIndex < data.length; rowIndex++) {
        const cells = rows[rowIndex]?.children || [];
        for (let gradeIndex = 0; gradeIndex < columns.length; gradeIndex++) {
            const expected = String(data[rowIndex]?.[gradeIndex] ?? '').trim();
            if (!expected) continue;
            const cell = cells[columns[gradeIndex]];
            if (!cell || !sameGrade(cell.textContent, expected)) {
                mismatches.push({
                    row: rowIndex + 1,
                    column: ['Prelim', 'Midterm', 'Final'][gradeIndex],
                    value: expected,
                    gradeIndex
                });
            }
        }
    }
    return mismatches;
}

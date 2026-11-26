(() => {
    console.info('GradeBridge content build 1.0.1: empty-cell mode');
    if (window.gradeBridgeListener) chrome.runtime.onMessage.removeListener(window.gradeBridgeListener);
    window.gradeBridgeListener = (request, sender, sendResponse) => {
        if (request.action !== 'fill_grades') return;
        fillEmptyGrades(request.data).then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
        return true;
    };
    chrome.runtime.onMessage.addListener(window.gradeBridgeListener);

    async function fillEmptyGrades(data) {
        const container = document.querySelector('#editFinalGradeModalData');
        const table = container?.querySelector('.ht_master table.htCore');
        if (!container || !table) return fail('Could not find the open grade-entry modal.');
        const headerCells = [...(table.querySelector('thead tr')?.children || [])];
        const headers = headerCells.map(cell => cell.textContent.trim().toLowerCase());
        const aliases = [['prelim grade', 'prelim'], ['midterm grade', 'midterm'], ['final grade', 'final']];
        const columns = aliases.map(names => names.map(name => headers.indexOf(name)).find(index => index >= 0));
        if (columns.some(index => index === undefined)) return fail('Could not locate Prelim, Midterm, and Final columns.');
        const studentRows = [...table.querySelectorAll('tbody tr')].filter(row => row.querySelector('.eg-student-no'));
        if (studentRows.length < data.length) return fail('Could not locate enough student rows.');

        let filledCount = 0;
        for (let rowIndex = 0; rowIndex < data.length; rowIndex++) {
            const cells = studentRows[rowIndex].children;
            let rowChanged = false;
            for (let gradeIndex = 0; gradeIndex < columns.length; gradeIndex++) {
                const value = String(data[rowIndex]?.[gradeIndex] ?? '').trim();
                const cell = cells[columns[gradeIndex]];
                if (!value || !cell || cell.textContent.trim() !== '') continue;
                if (!await editEmptyCell(cell, value, container)) return fail(`Could not edit ${['Prelim', 'Midterm', 'Final'][gradeIndex]} for row ${rowIndex + 1}.`);
                rowChanged = true;
            }
            if (rowChanged) filledCount++;
        }
        return { success: true, filledCount };
    }

    async function editEmptyCell(cell, value, scope) {
        cell.focus();
        const events = [
            new PointerEvent('pointerdown', { bubbles: true, cancelable: true }),
            new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
            new PointerEvent('pointerup', { bubbles: true, cancelable: true }),
            new MouseEvent('mouseup', { bubbles: true, cancelable: true }),
            new MouseEvent('click', { bubbles: true, cancelable: true }),
            new MouseEvent('dblclick', { bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true })
        ];
        for (const event of events) { cell.dispatchEvent(event); await wait(20); }
        cell.click();
        await wait(250);
        const editors = [...document.querySelectorAll('textarea.handsontableInput')];
        const editor = editors.find(item => item === document.activeElement) || editors.find(item => {
            const style = getComputedStyle(item);
            return style.visibility === 'visible' &&
                parseFloat(style.width) > 0 &&
                parseFloat(style.height) > 0;
        });
        if (!editor) return false;
        editor.focus();
        if (editor.isContentEditable) {
            editor.textContent = value;
            editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
        } else {
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
            const setValue = next => setter ? setter.call(editor, next) : (editor.value = next);
            setValue('');
            for (const character of value) {
                setValue(editor.value + character);
                const code = character.charCodeAt(0);
                editor.dispatchEvent(new KeyboardEvent('keydown', { key: character, code: character, keyCode: code, which: code, bubbles: true }));
                editor.dispatchEvent(new KeyboardEvent('keypress', { key: character, code: character, keyCode: code, which: code, bubbles: true }));
                editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: character }));
                editor.dispatchEvent(new KeyboardEvent('keyup', { key: character, code: character, keyCode: code, which: code, bubbles: true }));
            }
        }
        editor.dispatchEvent(new Event('change', { bubbles: true }));
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, bubbles: true, cancelable: true }));
        editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', code: 'Tab', keyCode: 9, bubbles: true, cancelable: true }));
        editor.blur();
        await wait(350);
        const rendered = cell.textContent.trim();
        return rendered === value || rendered === Number(value).toFixed(2);
    }

    function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
    function fail(error) { return { success: false, error }; }
})();

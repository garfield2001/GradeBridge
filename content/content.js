// Prevent multiple injections
if (typeof window.gradeBridgeInjected === 'undefined') {
    window.gradeBridgeInjected = true;

    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request.action === "fill_grades") {
            fillGradesAsync(request.data, sendResponse).catch(error => {
                console.error("GradeBridge Error:", error);
                sendResponse({ success: false, error: error.message });
            });
            return true;
        }
    });

    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

    async function fillGradesAsync(data, sendResponse) {
        // Hardcode RMMC exclusive headers
        const headers = ['Prelim Grade', 'Midterm Grade', 'Final Grade'];
        
        // 1. Find the modal table.
        const tables = document.querySelectorAll('table');
        let targetTable = null;

        for (let table of tables) {
            const text = table.textContent;
            // Find a table that contains at least one of the custom headers
            const hasHeader = headers.some(h => text.includes(h));
            if (hasHeader) {
                targetTable = table;
                break;
            }
        }

        if (!targetTable) {
            return sendResponse({
                success: false,
                error: `Could not find a table with headers: ${headers.join(', ')}. Please check your settings.`
            });
        }
        
        // 2. Map custom headers to column indices
        const columnMap = {}; 
        
        // Find the header row (usually the first row in the table, or first in thead)
        let headerRow = targetTable.querySelector('thead tr');
        if (!headerRow) headerRow = targetTable.querySelector('tr');
        
        if (headerRow) {
            const headerCells = headerRow.children; // Grabs both th and td
            for (let i = 0; i < headerCells.length; i++) {
                const cellText = headerCells[i].textContent.trim();
                for (let h of headers) {
                    if (cellText.includes(h) && columnMap[h] === undefined) {
                        columnMap[h] = i;
                    }
                }
            }
        }
        
        // If we couldn't map ANY headers, fail safely.
        if (Object.keys(columnMap).length === 0) {
            return sendResponse({
                success: false,
                error: `Found the table, but couldn't locate columns matching: ${headers.join(', ')}.`
            });
        }
        
        // --- SETUP SHIELD & TOAST ---
        let isCancelled = false;
        
        // 1. Create a "Ghost Shield" using event capture instead of a DOM element.
        const blockHumanInteraction = (e) => {
            if (e.isTrusted && !['Escape'].includes(e.key)) {
                e.stopPropagation();
                e.preventDefault();
            }
        };
        document.addEventListener('mousedown', blockHumanInteraction, true);
        document.addEventListener('click', blockHumanInteraction, true);
        document.addEventListener('keydown', blockHumanInteraction, true);
        
        const toast = document.createElement('div');
        toast.style.position = 'fixed';
        toast.style.bottom = '30px';
        toast.style.right = '30px';
        toast.style.backgroundColor = '#4F46E5'; // Indigo
        toast.style.color = 'white';
        toast.style.padding = '16px 24px';
        toast.style.borderRadius = '12px';
        toast.style.boxShadow = '0 10px 25px rgba(0,0,0,0.2)';
        toast.style.zIndex = '999999';
        toast.style.fontFamily = '"Inter", sans-serif';
        toast.style.fontSize = '16px';
        toast.style.fontWeight = '600';
        toast.innerText = '🤖 GradeBridge is grading... (Press ESC to stop)';
        
        document.body.appendChild(toast);
        
        const escListener = (e) => {
            if (e.key === 'Escape') {
                isCancelled = true;
                toast.style.backgroundColor = '#EF4444'; // Red
                toast.innerText = '🛑 GradeBridge Stopped.';
            }
        };
        document.addEventListener('keydown', escListener);
        // ----------------------------

        // 2. Find all data rows
        const tbody = targetTable.querySelector('tbody') || targetTable;
        const rows = tbody.querySelectorAll('tr');

        let filledCount = 0;
        let dataIndex = 0;

        // This function simulates the double-click required to open the input field
        const simulateClickToEdit = async (tdEl, value) => {
            if (!tdEl) return false;
            
            // 1. Force the cell into focus
            tdEl.focus(); 
            
            // 2. Fire a massive, comprehensive sequence of events to wake up the grid editor
            const wakeUpEvents = [
                new PointerEvent('pointerdown', { bubbles: true, cancelable: true }),
                new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
                new PointerEvent('pointerup', { bubbles: true, cancelable: true }),
                new MouseEvent('mouseup', { bubbles: true, cancelable: true }),
                new MouseEvent('click', { bubbles: true, cancelable: true }),
                new MouseEvent('dblclick', { bubbles: true, cancelable: true }),
                new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true })
            ];
            
            for (let ev of wakeUpEvents) {
                tdEl.dispatchEvent(ev);
                await sleep(20); 
            }
            
            // Fallback to native click
            tdEl.click();
            
            await sleep(300); 
            
            let inputEl = tdEl.querySelector('input, textarea, [contenteditable="true"]');
            
            if (!inputEl && document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
                inputEl = document.activeElement;
            }
            
            if (!inputEl) {
                const allInputs = targetTable.querySelectorAll('input:not([type="hidden"]), textarea');
                if (allInputs.length > 0) {
                    inputEl = allInputs[0]; 
                }
            }

            if (inputEl) {
                let cleanVal = (value === undefined || value === null) ? '' : value.toString().trim();
                
                inputEl.focus();
                inputEl.value = "";
                
                try {
                    const pasteEvent = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
                    pasteEvent.clipboardData.setData('text/plain', cleanVal);
                    inputEl.dispatchEvent(pasteEvent);
                } catch(e) {}

                for (let i = 0; i < cleanVal.length; i++) {
                    if (isCancelled) break; 
                    
                    const char = cleanVal[i];
                    inputEl.value += char;
                    
                    try {
                        const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                        if (nativeInputValueSetter) nativeInputValueSetter.call(inputEl, inputEl.value);
                    } catch(e) {}

                    const charCode = char.charCodeAt(0);
                    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: char, keyCode: charCode, which: charCode, bubbles: true }));
                    inputEl.dispatchEvent(new KeyboardEvent('keypress', { key: char, keyCode: charCode, which: charCode, bubbles: true }));
                    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                    inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: char, keyCode: charCode, which: charCode, bubbles: true }));
                    
                    await sleep(20); 
                }
                
                inputEl.dispatchEvent(new Event('change', { bubbles: true }));

                inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                inputEl.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                
                inputEl.dispatchEvent(new Event('blur', { bubbles: true }));

                return true;
            } else if (tdEl.isContentEditable) {
                tdEl.innerText = (value === undefined || value === null) ? '' : value.toString().trim();
                tdEl.dispatchEvent(new Event('input', { bubbles: true }));
                tdEl.dispatchEvent(new Event('blur', { bubbles: true }));
                return true;
            } else {
                console.warn("Could not find the input field after clicking the cell. The website might be blocking automated clicks.", tdEl);
                return false;
            }
        };

        // 3. Iterate over the rows and inject grades
        for (let i = 0; i < rows.length; i++) {
            if (isCancelled || dataIndex >= data.length) break;

            const row = rows[i];

            // Use .children instead of querySelectorAll('td') to ensure indices perfectly match the header row indices
            // (Even if the first column is a <th> row header)
            const cells = row.children;

            // Find the maximum mapped column index to ensure this row is a data row
            const maxColIndex = Math.max(...Object.values(columnMap));
            
            // Only process if this row has enough columns (it's a real student data row)
            // We check for row.querySelector('td') to skip the header row itself if it's in tbody
            if (cells.length > maxColIndex && row.querySelector('td')) {
                const studentData = data[dataIndex];
                
                // Dynamically fill columns based on custom headers
                for (let hIndex = 0; hIndex < headers.length; hIndex++) {
                    if (isCancelled) break;
                    
                    const headerName = headers[hIndex];
                    const colIdx = columnMap[headerName];
                    
                    if (colIdx !== undefined && studentData.length > hIndex && studentData[hIndex].trim() !== "") {
                        await simulateClickToEdit(cells[colIdx], studentData[hIndex]);
                        await sleep(150 + Math.random() * 200); 
                    }
                }

                filledCount++;
                dataIndex++;
            }
        }

        // --- CLEANUP ---
        document.removeEventListener('keydown', escListener);
        document.removeEventListener('mousedown', blockHumanInteraction, true);
        document.removeEventListener('click', blockHumanInteraction, true);
        document.removeEventListener('keydown', blockHumanInteraction, true);
        
        if (isCancelled) {
            setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 3000);
            return sendResponse({ success: false, error: "Grading stopped by user." });
        }

        // Show Success Toast
        toast.style.backgroundColor = '#10B981'; // Emerald Green
        toast.innerText = `✅ Successfully filled grades for ${filledCount} students!`;
        setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 4000);

        return sendResponse({ success: true, filledCount: filledCount });
    }
}

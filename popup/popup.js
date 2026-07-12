document.addEventListener('DOMContentLoaded', () => {
    const fillBtn = document.getElementById('fillBtn');
    const gradeDataInput = document.getElementById('gradeData');
    const statusEl = document.getElementById('status');

    fillBtn.addEventListener('click', async () => {
        const rawData = gradeDataInput.value.trim();
        
        if (!rawData) {
            showStatus('Please paste the grades first.', 'error');
            return;
        }

        // Parse TSV (Tab Separated Values) from Excel/Google Sheets
        const rows = rawData.split(/\r?\n/).map(row => row.split('\t'));
        
        if (rows.length === 0 || rows[0].length === 0) {
            showStatus('Invalid data format.', 'error');
            return;
        }
        
        // Smart Data Validation / Sanity Check
        let hasInvalidData = false;
        for (let r = 0; r < rows.length; r++) {
            for (let c = 0; c < rows[r].length; c++) {
                if (rows[r][c].trim().length > 15) {
                    hasInvalidData = true;
                    break;
                }
            }
            if (hasInvalidData) break;
        }

        if (hasInvalidData) {
            showStatus('Error: Pasted data contains long text (likely names). Please only copy the grade numbers!', 'error');
            return;
        }

        try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            
            if (!tab) {
                showStatus('Cannot access the current tab.', 'error');
                return;
            }
            
            // STRICT RMMC LOCK
            if (!tab.url.includes("rmmcmain.com")) {
                 showStatus('This extension is built exclusively for the RMMC grading page.', 'error');
                 return;
            }

            await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                files: ['content/content.js']
            });
            
            chrome.tabs.sendMessage(tab.id, { 
                action: "fill_grades", 
                data: rows
            }, (response) => {
                if (chrome.runtime.lastError) {
                     showStatus('Error communicating with the page.', 'error');
                     console.error(chrome.runtime.lastError);
                } else if (response && response.success) {
                     showStatus(`Success! Filled grades for ${response.filledCount} students.`, 'success');
                } else {
                     showStatus(response?.error || 'Failed to fill grades. Is the grading modal open?', 'error');
                }
            });
            
        } catch (error) {
            showStatus(`Error: ${error.message}`, 'error');
            console.error(error);
        }
    });

    function showStatus(msg, type) {
        statusEl.textContent = msg;
        statusEl.className = type;
    }
});

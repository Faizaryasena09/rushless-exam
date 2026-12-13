export function parseDelimited(text, delimiter = ',') {
    const source = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let index = 0; index < source.length; index += 1) {
        const char = source[index];
        if (inQuotes) {
            if (char === '"') {
                if (source[index + 1] === '"') {
                    field += '"';
                    index += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                field += char;
            }
            continue;
        }

        if (char === '"') {
            inQuotes = true;
        } else if (char === delimiter) {
            row.push(field);
            field = '';
        } else if (char === '\n') {
            row.push(field);
            rows.push(row);
            row = [];
            field = '';
        } else {
            field += char;
        }
    }

    if (field !== '' || row.length > 0) {
        row.push(field);
        rows.push(row);
    }

    return rows.filter(columns => columns.some(value => String(value).trim() !== ''));
}

export function quoteDelimited(value, delimiter = ',') {
    const stringValue = String(value ?? '');
    if (stringValue.includes(delimiter) || stringValue.includes('"') || /[\r\n]/.test(stringValue)) {
        return `"${stringValue.replace(/"/g, '""')}"`;
    }
    return stringValue;
}

export function rowToDelimited(values, delimiter = ',') {
    return values.map(value => quoteDelimited(value, delimiter)).join(delimiter);
}

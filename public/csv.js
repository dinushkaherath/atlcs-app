function csvCell(value='') {
  const text=String(value??'');
  // Spreadsheet apps can interpret quoted cells as formulas.
  const safe=/^\s*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text)?"'"+text:text;
  return '"'+safe.replaceAll('"','""')+'"';
}

export const csvRows=rows=>rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';

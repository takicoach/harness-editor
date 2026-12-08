export interface HandoffTable {
  title: string;
  rows: readonly { label: string; supported: boolean }[];
}

export function HandoffFieldTable({ table }: { table: HandoffTable }) {
  return <table>
    <caption>{table.title}</caption>
    <thead><tr><th scope="col">編集項目</th><th scope="col">既定の扱い</th></tr></thead>
    <tbody>{table.rows.map(({ label, supported }) => <tr key={label}>
      <th scope="row">{label}</th>
      <td>{supported ? '引き継ぐ' : '引き継がない'}</td>
    </tr>)}</tbody>
  </table>;
}

/**
 * チュートリアル図鑑（HelpModal）のデータと純関数。
 * ホームと編集画面の使い方をまとめた図鑑。
 *
 * **文言は実装に追随させること。**
 * 通常項目の画像は `npm run docs:help-shots -- <topicId>` で収録する。
 */

import type { HandoffTable } from '../components/HandoffFieldTable';

export type HelpCategory = '基本' | 'AI' | '編集' | '仕上げ';

export const HELP_CATEGORIES: HelpCategory[] = ['基本', 'AI', '編集', '仕上げ'];

export interface HelpSection {
  title: string;
  lines: readonly string[];
}

export interface HelpTopic {
  id: string;
  no: number;
  title: string;
  category: HelpCategory;
  description: string;
  trackDescription?: string;
  sections?: readonly HelpSection[];
  handoffTables?: readonly HandoffTable[];
  /**
   * 機能世代タグ（例 '2026-08'）。現行世代（featureSeen.ts の CURRENT_FEATURE_GENERATION）と
   * 一致する項目には未読のあいだ NEW バッジが出る。新機能を足したらここに 1 行付けるだけでよい。
   */
  addedIn?: string;
}

const commonTopics: HelpTopic[] = [
  {
    id: 'home',
    no: 1,
    title: 'ホーム画面',
    category: '基本',
    addedIn: '2026-08',
    description:
      'これがホーム画面です。作った動画がここに並んでいきます。動画を選ぶとすぐ編集画面が開きます。' +
      '各カードには「保存先」（パソコン上のどのフォルダにあるか）が出ます。ステータスバッジのメニューから「保存先を開く」を選ぶと、そのフォルダが Finder で開きます。' +
      '外付けドライブの動画をリンクで取り込んだ場合は「動画の実体」の行にリンク先が出て、未接続や差し替わりのときは赤で知らせます。' +
      '右上の「…」の「テーマ」で、システム・ライト・ダークを切り替えられます。',
  },
  {
    id: 'board',
    no: 2,
    title: '進行ボード',
    category: '基本',
    addedIn: '2026-08',
    description:
      'ホーム右上の表示切り替えで「進行ボード」にすると、動画ごとの進み具合をボードで見られます。' +
      'カードをドラッグして別の列へ動かすと、その状態に固定されて「手動」バッジが付きます（バッジメニューの「自動判定に戻す」で解除）。' +
      '各カードの下には「文字起こし→カット→テロップ→SE/BGM→書き出し」の工程の進み具合が自動表示されます。' +
      '「時間軸」にすると、1 行 1 本で取り込み・文字起こし・書き出し・AI の作業がいつ動いたかを横の帯で見られます（j/k で移動、+/- で幅、n で今へ、Esc で閉じる）。',
  },
  {
    id: 'create',
    no: 3,
    title: '動画を作成する',
    category: '基本',
    addedIn: '2026-08',
    description:
      'ホームの「＋ 新しく作る」の「動画から作る」で動画ファイルを選ぶか、動画ファイルをホーム画面にドラッグ＆ドロップすると、新しいプロジェクトが作られます。' +
      '動画を複数選ぶ・落とすと、1 本ずつ別のプロジェクトになります（ショート動画をまとめて始める時に便利です。作り終えるとホームに戻ります）。' +
      'フォルダを落とすと、中の動画を素材欄に入れた 1 つのプロジェクトになります（タイムラインには並べません。最初に置いた動画の向き・大きさにプロジェクトが合います）。' +
      'プロジェクト名を付けたら「作成」。取り込みには少し時間がかかることがあります。' +
      '取り込みは、同じ動画が登録済みの場所にあれば、コピーせずリンクで繋ぎます。Mac では「フォルダから選ぶ」の「＋ 場所を足す」で素材のフォルダを登録できます。' +
      '必ずコピーしたいときは作成画面の「コピーして取り込む」にチェックを入れてください。外付けの動画を直接選びたいときは「＋ 新しく作る」の「フォルダから選ぶ」が使えます。' +
      '音声（ポッドキャスト）や画像からも作れます。画像は複数選ぶと、選んだ順に1枚5秒で並びます（複数の画像はコピーして取り込みます）。',
  },
  {
    id: 'mcp',
    no: 5,
    title: 'AI と接続する',
    category: 'AI',
    description:
      '初めて起動すると「AI の準備」が出ます。「準備を始める」を押すと、Claude Code・Codex など AI に編集を頼むための部品を自動で入れます。' +
      '入ったら、契約のある方の「ログインする」を押してブラウザでログインし、「編集を始める」を押します。あとでやる時は、ホームの右上の「…」の「AI の準備」からいつでも開けます。' +
      '準備ができたら、画面右端の縦タブの「AI に頼む」（AI の印）を押すと AI に指示を出す画面が開きます。設定ファイルを書く必要はありません。' +
      '複数の AI を入れている場合は、AI 画面の上部で「Claude」「Codex」「Antigravity」を切り替えられます。' +
      'Antigravity（Google の AI）は自動では入らないので、使う時は Antigravity の公式の手順で入れてください。ログインは AI 画面で起動した時に Antigravity が案内します。',
  },
  {
    id: 'ai-tab',
    no: 6,
    title: 'AI に編集を頼む',
    category: 'AI',
    description:
      '画面右端の縦タブの「AI に頼む」（AI の印）から、接続した AI に「ここをカットして」「テロップを赤に」など編集を頼めます。' +
      'AI は開いた時に起動し、今の案件とモードを分かった状態であいさつします。入力欄に「冒頭を詰めて」のように打って Enter で頼めます。' +
      '縦タブの字幕一覧・台本・調整を押すとそのパネルに戻ります。開いているタブをもう一度押すと右パネルを畳みます。' +
      'ホーム（一覧・進行ボード・時間軸）の上の「AI に頼む」でも同じ AI が右に開きます。上の「対象」で案件を選ぶと、案件を開かずにその案件を頼めます（AI が直すと看板の表示も変わります）。',
  },
  {
    id: 'ai-modes',
    no: 7,
    title: 'AI の作業を確認する',
    category: 'AI',
    description:
      '画面上部の「AIの作業」で、この動画に対する AI の処理状況や変更案を確認できます。' +
      '作業の結果と、人が確認・採用した内容は別々に表示されます。確認が必要な案内が出たときも、ここから内容を確認します。',
  },
  {
    id: 'materials',
    no: 8,
    title: '素材を追加する（左カラム）',
    category: '編集',
    description:
      '左パネルの「素材」には動画・画像・BGM・効果音が種類別に並びます。' +
      '動画や画像は「素材を追加」で元ファイルを参照し、「コピーして追加」で案件内にコピーできます。Finder からのドラッグ＆ドロップにも対応しています。' +
      '取り込んだ素材は「再生位置に置く」かダブルクリックで配置し、タイムラインへドラッグすると好きな位置に置けます。',
  },
  {
    id: 'timeline',
    no: 9,
    title: 'タイムラインで編集する',
    category: '編集',
    description:
      '画面下の「シーケンス」がタイムラインです。「選択」でクリップを動かし、「分割」で切れ目を入れ、「なぞってカット」で取り除く範囲を選びます。' +
      '「スナップ」は端や再生位置に合わせる補助、「詰める」は端を短くした範囲を全トラックから取り除いて詰める機能です。ズームで拡大し、「全体」で動画全体を表示できます。' +
      'トークの間をまとめて詰めるには、編集画面の「調整」タブ上部にある「無音カット」を開き、「解析開始」を押します。候補はオレンジの網掛けでタイムラインに表示され、数値を変えると追従します。音量の閾値・最小の無音長・発話前後の余白を調整し、必要ならつなぎ目を試聴して一括適用します。元の素材は残り、「仕上げ」の赤い網掛けから部分的に戻せます。一括操作は1回の「元に戻す」で取り消せます。' +
      'シーン転換は画面上部の「仕上げ」から、右の「調整」にある「シーン転換」で設定します。',
  },
  {
    id: 'add-button',
    no: 10,
    title: 'テロップ・画像・音を追加する',
    category: '編集',
    trackDescription:
      'タイムラインの「追加」からテロップ・タイトル・図形・画像・BGM・効果音を選びます。' +
      'テロップとタイトルは再生位置に追加します。図形は種類を選び、プレビュー上でドラッグして描きます。' +
      '素材の行にある「再生位置に置く」（＋）を押すか、行をタイムラインへドラッグすると配置できます。' +
      'タイムラインで映像や画像を選び、「調整」の「カーブ」で明るさや赤・緑・青の点を調整します。' +
      '「見た目」では LUT の読み込み・強度調整・適用前との比較ができます。',
    description:
      'プレビューの左に道具列があります（高さが足りないときはプレビューの下に並びます）。' +
      '並びは「＋ テロップ」「＋ タイトル」「＋ 図形」「＋ 画像」「＋ BGM」「＋ 効果音」で、ボタンはアイコンだけなので、マウスを乗せると名前が出ます。' +
      'テロップとタイトルは再生位置に追加します。図形は種類を選び、プレビュー上でドラッグして描きます。' +
      '画像・BGM・効果音のボタンは左の素材パネルを開きます。使う素材を選んで「再生位置に置く」を押してください。動画も左の素材パネルから配置できます。' +
      'タイムラインで画像を選び、「調整」の「見た目」を開くと「カーブ」で明るさや赤・緑・青の点を調整できます。' +
      '「.cubeファイルを読み込む」で LUT を追加し、強度を変えたり「LUT適用前と比較」で見比べたりできます。' +
      '「設定をコピー」と「貼り付け」で、別の画像や映像に同じ色の設定を使えます。',
  },
  {
    id: 'telop',
    no: 11,
    title: '字幕・テロップを編集する',
    category: '編集',
    description:
      '右の「字幕一覧」では、文字起こしのことばをなぞってカットする範囲を選び、一覧の行から本文を編集できます。' +
      '「字幕・テロップ」または道具列の「＋ テロップ」で追加できます。選んだ字幕のスタイルや配置は「調整」で変更します。' +
      '撮影台本を使うときは、隣の「台本」を開きます。',
  },
  {
    // 「編集」カテゴリのブロック内に置く（HelpModal はカテゴリを登場順にグループ化するため、
    // 末尾に足すと「編集」の見出しが2つに割れて React の key も重複する）。
    id: 'trash',
    no: 12,
    title: '削除とゴミ箱',
    category: '編集',
    addedIn: '2026-08',
    description:
      'いらない素材は、素材欄の行の「ゴミ箱へ移す」で片付けます（確認が出ます。既定はキャンセル）。タイムラインで使っている素材は移せないので、先に使っている箇所を消してください。' +
      '移した素材は、素材欄の上の「ゴミ箱」で「復元」すると元の一覧に戻ります。「完全削除」「ゴミ箱を空にする」は元に戻せません。リンクで入れた素材は、ゴミ箱へ移しても完全削除しても元の動画・音声ファイルは消えません（リンクを外すだけです）。' +
      '「案件から外す」は一覧から外すだけで、ファイルは案件フォルダに残ります。' +
      'プロジェクトはホームのカード右上のゴミ箱アイコン、またはバッジメニュー「ゴミ箱へ移動」から片付けられます。' +
      'まとめて片付けたいときは、ホーム上部の「選択」を押してカードをポチポチ選び、下に出るバーの「ゴミ箱へ移動」で一括移動できます（選択中はカードの並び替えや開く操作は止まります）。' +
      'ホーム上部の「ゴミ箱」で、移動したプロジェクトの復元や完全削除ができます。',
  },
  {
    id: 'save',
    no: 21,
    title: '保存',
    category: '仕上げ',
    description:
      'プロジェクト名の隣に「未保存の変更」「処理中…」「保存済み」と状態が表示されます。この状態の文字を押すと、今すぐ保存します（⌘S／Ctrl+S でも保存できます）。' +
      'その隣が「自動保存」の切り替えです。入にすると、編集の手が止まったあとに自動で保存されます。',
  },
  {
    id: 'render',
    no: 22,
    title: '書き出し',
    category: '仕上げ',
    description:
      '編集が終わったら「書き出し」で動画ファイルにします。投稿先に合わせたプリセットが3つ出ます——動画の向きに応じた「投稿用（高画質）」（縦なら ショート / Reels、横なら YouTube、正方形ならフィード）、「標準（画質とサイズのバランス）」、「軽量・確認用（720p・共有やX投稿に）」。' +
      '同じパネルで解像度と画質を個別に選ぶこともできます。開始すると編集内容が保存され、動画が書き出されます。完成後は「動画を保存」から受け取れます。過去の結果は「書き出し履歴」で確認できます。' +
      '「キューに追加」を選ぶと、その時点の編集内容と設定を保存し、先の書き出しが終わってから順に始めます。別の設定で続けて出すには「追加の書き出し設定」を開きます。実行中と順番待ちの項目は、書き出し履歴から選んで個別に中止できます。' +
      'Apple シリコン搭載の Mac では「書き出しの方式」で「速い方式（おすすめ）」を選べます。解像度が「そのまま」のときに使え、ファイルが大きくなることがあります。ほかの解像度では「今までの方式」で書き出します。',
    sections: [
      { title: 'よく使う書き出し設定を保存', lines: [
        '解像度や画質を決めたら、書き出し設定で「プリセットに名前を付けて保存」を開きます。',
        '「書き出しプリセットを保存」で登録すると、次回から一覧で呼び出せます。',
      ] },
      { title: '書き出せなかったとき', lines: [
        '失敗の欄に表示される理由と、次にできる操作を確認してください。',
        '空き容量が足りないときは保存先の空きを増やすか、解像度や画質を変えて書き出し直します。',
      ] },
    ],
  },
  {
    id: 'layout',
    no: 23,
    title: '⚙ 設定（レイアウト・テーマほか）',
    category: '仕上げ',
    description:
      '画面上部の右の「…」から「設定」を開きます。テーマはシステム・ライト・ダーク、表示の密度はコンパクト・標準から選べます。' +
      '右パネルの「ふつう／縦長」とタイムラインの「ふつう／全幅」は、仕上げタブで使えます。「確認」と編集タブでは切り替えられません。' +
      'セーフエリア、再生速度の上限、スナップの初期状態、操作音もここで設定します。「すべてのキー」でショートカットを確認し、「使い方を見る」でこの図鑑を開けます。',
  },
];

export interface HelpTopicExtension {
  topics: readonly HelpTopic[];
  describe?(topic: HelpTopic): string;
  sections?: Readonly<Record<string, readonly HelpSection[]>>;
}

/** Preserve the order of the common topics even when optional topics are absent. Extensions apply in the given order. */
export function buildHelpTopics(...extensions: readonly (HelpTopicExtension | undefined)[]): HelpTopic[] {
  const installed = extensions.filter((extension): extension is HelpTopicExtension => extension !== undefined);
  return [...commonTopics, ...installed.flatMap(extension => extension.topics)]
    .sort((a, b) => a.no - b.no).map((topic, index) => ({
      ...topic,
      no: index + 1,
      description: installed.reduce((text, extension) => extension.describe?.({ ...topic, description: text }) ?? text, topic.description),
      sections: [...(topic.sections ?? []), ...installed.flatMap(extension => extension.sections?.[topic.id] ?? [])],
    }));
}

export const HELP_TOPICS = buildHelpTopics();

/** 検索語（タイトル・本文の部分一致・大小文字無視）とカテゴリで絞り込む純関数。 */
export function filterHelpTopics(
  topics: HelpTopic[],
  query: string,
  category: HelpCategory | 'all',
): HelpTopic[] {
  const q = query.trim().toLowerCase();
  return topics.filter((t) => {
    if (category !== 'all' && t.category !== category) return false;
    if (q === '') return true;
    const matches = (text: string) => text.toLowerCase().includes(q);
    return matches(t.title) || matches(t.description)
      || t.sections?.some(section => matches(section.title) || section.lines.some(matches))
      || t.handoffTables?.some(table => matches(table.title) || table.rows.some(row => matches(row.label)));
  });
}

/** 現在の絞り込み結果内で id が指す項目の index（無ければ -1）。 */
export function indexOfTopic(topics: HelpTopic[], id: string | null): number {
  if (id === null) return -1;
  return topics.findIndex((t) => t.id === id);
}

/**
 * 選択中 id が現在の絞り込み結果に含まれていればそのまま、含まれなければ
 * 先頭項目（無ければ null）へフォールバックする、選択解決の純関数。
 */
export function resolveSelection(topics: HelpTopic[], selectedId: string | null): string | null {
  if (selectedId !== null && topics.some((t) => t.id === selectedId)) return selectedId;
  return topics[0]?.id ?? null;
}

/** 前へ（先頭では null＝無効）。 */
export function prevTopicId(topics: HelpTopic[], selectedId: string | null): string | null {
  const i = indexOfTopic(topics, selectedId);
  if (i <= 0) return null;
  return topics[i - 1]?.id ?? null;
}

/** 次へ（末尾では null＝無効）。 */
export function nextTopicId(topics: HelpTopic[], selectedId: string | null): string | null {
  const i = indexOfTopic(topics, selectedId);
  if (i < 0 || i >= topics.length - 1) return null;
  return topics[i + 1]?.id ?? null;
}

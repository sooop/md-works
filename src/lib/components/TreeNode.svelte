<script module lang="ts">
  /** 항목이 정말 새로 생기거나 사라졌는지 판정하는 함수 묶음(DocTree 가 만들어 내려 준다) */
  export interface TreeFx {
    /** 새로 생긴 경로인가(처음 그려질 때·펼침·필터로 다시 그려지는 것은 아니다) */
    isNew: (path: string, parent: string) => boolean;
    /** 트리에서 실제로 사라진 경로인가(접기·필터로 가려지는 것은 아니다) */
    isGone: (path: string, parent: string) => boolean;
  }
</script>

<script lang="ts">
  import { getContext, onDestroy, tick } from 'svelte';
  import { insertFx, removeFx, slideFx, animOn, flyGhost, type FlyRect } from '../motion';
  import TreeNode from './TreeNode.svelte';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Folder from '@lucide/svelte/icons/folder';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import FileText from '@lucide/svelte/icons/file-text';
  import FilePlus from '@lucide/svelte/icons/file-plus';
  import FolderPlus from '@lucide/svelte/icons/folder-plus';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import { stripExt, fmtDateTime } from '../utils';
  import { tip } from '../tooltip.svelte';
  import { openContextMenu, openContextMenuAt, longPress, ctx } from '../contextmenu.svelte';
  import { highlight } from '../search/nameMatch';
  import { isCollapsed, toggleFolder, expandFolder, treeNav, treeKb, moveInOrder, moveManyInOrder, isArchived, setArchived } from '../docTree.svelte';
  import { splitPath, type DocNode } from '../docTree';
  import { exportFolder } from '../folderExportUi';
  import { TREE_CTL, dndUi, kbUi, selUi, type DragState, type TreeCtl } from './treeCtl';
  import { tsel, isPicked, toggle as togglePick, rangeTo, plainClick, moveAnchor } from '../treeSelect.svelte';
  import { movableTo, dirOf } from '../treeSelect';
  import RenameInput from './RenameInput.svelte';

  interface Props {
    node: DocNode;
    depth?: number;
    filter?: string;
    drag: DragState;
    /** dir 폴더 안에서 지금 화면에 보이는 형제 이름 순서(직접 정렬에서 끼워 넣을 위치를 구한다) */
    siblings: (dir: string) => string[];
    /** 같은 폴더의 마지막 항목인지(연결선이 'ㄴ' 자로 끝난다) */
    last?: boolean;
    fx: TreeFx;
    /** '보관됨' 구역 안의 항목인가(끌어 옮기기·새 글 만들기를 막고 메뉴에 '보관 해제'를 둔다) */
    arch?: boolean;
  }
  let { node, depth = 0, filter = '', drag, siblings, last = false, fx, arch = false }: Props = $props();
  const ctl = getContext<TreeCtl>(TREE_CTL);

  let renaming = $state(false);
  let nameEl = $state<HTMLElement>(); // 이름 칸(포커스를 받는 treeitem)
  const parent = $derived(node.dir ?? splitPath(node.path).folder);
  const shownName = $derived(node.type === 'file' ? stripExt(node.name) : node.name);
  const open = $derived(!!filter.trim() || !isCollapsed(node.path)); // 파일명 검색 중에는 일치 항목이 보이도록 모두 펼친다
  const parts = $derived(highlight(shownName, filter));
  // ---- 다중 선택 ----
  const picked = $derived(isPicked(node.path));
  /** 선택이 하나라도 있거나 선택 모드이면 aria-selected 는 '고른 항목'을 뜻한다(아니면 열린 글·선택한 폴더) */
  const selActive = $derived(tsel.mode || tsel.picked.length > 0);
  /** 이 항목이 선택돼 있고 일괄 대상이 둘 이상이면 그 묶음(정규화된 선택), 아니면 이 항목 하나 */
  const group = $derived(picked && tsel.picked.length > 1 ? selUi.group(node) : [node]);
  const bulk = $derived(group.length > 1);
  /** Ctrl/Cmd+클릭·Shift+클릭·선택 모드의 클릭은 선택만 바꾼다. 처리했으면 true */
  function pick(e: MouseEvent): boolean {
    if (e.shiftKey) { rangeTo(node.path); return true; }
    if (e.ctrlKey || e.metaKey || tsel.mode) { togglePick(node.path); return true; }
    return false;
  }
  const bulkItems = $derived.by(() => {
    const n = group.length;
    const allArch = group.every((g) => isArchived(g.path));
    const noneArch = !arch && group.every((g) => !isArchived(g.path));
    return [
      { label: `${n}개 이동…`, run: () => selUi.moveTo({ x: ctx.x, y: ctx.y }, nameEl) },
      ...(allArch ? [{ label: `${n}개 보관 해제`, run: () => selUi.archive(false) }] : noneArch ? [{ label: `${n}개 보관`, run: () => selUi.archive(true) }] : []),
      ...(ctl.downloadMany ? [
        { label: `${n}개 내려받기 · 백업 JSON`, run: () => selUi.download('json') },
        { label: `${n}개 내려받기 · MD 압축(zip)`, run: () => selUi.download('zip') },
        { label: `${n}개 내려받기 · 연결된 MD`, run: () => selUi.download('md') },
      ] : []),
      ...(ctl.removeMany ? [{ label: `${n}개 휴지통으로 이동`, run: () => selUi.remove(), danger: true, sep: true }] : []),
    ];
  });
  // 같은 폴더 안에서 한 칸 위·아래로(끌어 놓기의 대체 경로: 터치·키보드). 메뉴에는 움직일 수 있는 방향만 넣는다
  const slot = $derived.by(() => {
    const cur = siblings(parent);
    const i = cur.indexOf(node.name);
    return { cur, i, canUp: i > 0, canDown: i >= 0 && i < cur.length - 1 };
  });
  function shift(delta: -1 | 1) {
    const { cur, i } = slot;
    const j = i + delta;
    if (i < 0 || j < 0 || j >= cur.length) return;
    const rest = cur.filter((n) => n !== node.name);
    moveInOrder(parent, cur, node.name, rest[j]); // rest[j] 가 없으면 맨 뒤
    void tick().then(() => kbUi.focus(node.path));
  }
  const singleItems = $derived([
    ...(node.type === 'dir' && !arch ? [{ label: '새 문서', run: () => ctl.createDoc(node.path) }, { label: '새 폴더', run: () => ctl.createFolder(node.path) }] : []),
    { label: '이름 변경', run: () => { renaming = true; }, sep: node.type === 'dir' && !arch },
    { label: '이동…', run: () => kbUi.moveTo(node, { x: ctx.x, y: ctx.y }, nameEl) },
    ...(slot.canUp ? [{ label: '위로 올리기', run: () => shift(-1) }] : []),
    ...(slot.canDown ? [{ label: '아래로 내리기', run: () => shift(1) }] : []),
    ...(isArchived(node.path) ? [{ label: '보관 해제', run: () => setArchived([node.path], false) }] : arch ? [] : [{ label: '보관', run: () => setArchived([node.path], true) }]),
    ...(node.type === 'dir' ? [
      { label: '내보내기 · 백업 JSON', run: () => void exportFolder('json', node) },
      { label: '내보내기 · MD 압축(zip)', run: () => void exportFolder('zip', node) },
      { label: '내보내기 · 연결된 MD', run: () => void exportFolder('md', node), sep: true },
    ] : []),
    { label: '휴지통으로 이동', run: () => ctl.remove(node), danger: true, sep: true },
  ]);
  const menuItems = $derived(bulk ? bulkItems : singleItems);

  // 트리에서 직접 연 글은 열린 글이 바뀌어도 접어 둔 폴더를 다시 펼치지 않는다(DocTree 의 onActiveChange).
  // 클릭(e 있음)은 수식키에 따라 선택만 바꾸거나, 그냥 클릭이면 선택을 풀고 연다. 키보드(Enter)는 선택을 건드리지 않고 범위 기준만 옮긴다
  const openFile = (e?: MouseEvent) => {
    if (e) { if (pick(e)) return; plainClick(node.path); } else moveAnchor(node.path);
    treeNav.fromTree = node.path;
    ctl.open(node);
  };
  // 삽입·삭제 효과는 항목이 트리에 실제로 생기거나 사라질 때만 재생한다. <li> 는 컴포넌트의 최상위라 |global 이 필요하고,
  // 그러면 상위 블록(폴더 펼침·접힘, 필터, 사이드바 열고 닫기)이 바뀔 때도 불리므로 여기서 걸러 낸다
  const none = { duration: 0 };
  const insFx = (n: Element, p: { collapse?: boolean }, o: { direction: 'in' | 'out' | 'both' }) => (fx.isNew(node.path, parent) ? insertFx(n, p, o) : none);
  const rmFx = (n: Element, p: { collapse?: boolean }, o: { direction: 'in' | 'out' | 'both' }) => (fx.isGone(node.path, parent) ? removeFx(n, p, o) : none);
  /** 이 폴더가 선택돼 있으면 그 아래 항목 전체를 '현재 범위'로 묶어 보인다 */
  /** 펼친 폴더 행은 스크롤해도 위에 남긴다(깊이 3단계까지 쌓는다) */
  const stick = $derived(node.type === 'dir' && open && !!node.children?.length && depth < 4);

  // Enter·Space 로 누른 것과 같게(div 라서 직접 처리한다). 이름 바꾸는 입력에서 온 키는 건드리지 않는다.
  // F2 이름 변경 · Delete 삭제 · Shift+F10/메뉴 키 우클릭 메뉴. ↑↓←→·Home·End 는 DocTree 가 맡는다. 한글 조합 중 키는 무시
  function key(e: KeyboardEvent, run: () => void) {
    if (e.target !== e.currentTarget || e.isComposing || e.keyCode === 229) return;
    // Ctrl+Space(선택 모드에서는 Space)는 선택 토글
    if (e.key === ' ' && (e.ctrlKey || tsel.mode) && !e.altKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); togglePick(node.path); return; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(); return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !filter.trim()) { e.preventDefault(); shift(e.key === 'ArrowUp' ? -1 : 1); return; } // Alt+↑/↓: 순서 바꾸기
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'F2' && !e.shiftKey) { e.preventDefault(); renaming = true; }
    else if (e.key === 'Delete' && !e.shiftKey) { e.preventDefault(); void removeByKey(); }
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); openMenuFrom(e.currentTarget as HTMLElement); }
  }
  async function removeByKey() {
    // 선택된 항목에서 누르면 선택 전체를 지운다(삭제 단추가 있을 때)
    if (bulk && ctl.removeMany) await selUi.remove();
    else await ctl.remove(node); // 휴지통으로 보낸다(확인 없음). 지워졌으면 이 행이 사라지므로 가까운 행으로 포커스를 옮긴다
    kbUi.expectRefocus();
  }
  /** 행의 이름 칸 바로 아래(또는 ⋯ 단추 아래)에 우클릭 메뉴를 연다 */
  function openMenuFrom(el: HTMLElement) {
    const r = el.getBoundingClientRect();
    openContextMenuAt(Math.min(r.left + 28, r.right - 8), r.bottom - 4, menuItems, nameEl ?? el);
  }
  const onFocus = () => { treeKb.last = node.path; };
  /** 행 툴팁: 오래 머물렀을 때만 띄우고(0.8초), 지나가는 행마다 연달아 뜨지 않게 하며, 선택 중에는 띄우지 않는다 */
  const ROW_TIP = { delay: 800, warm: false, quiet: () => tsel.mode || tsel.picked.length > 0 };

  // 폴더 한 번 클릭 = 선택 + 접기/펼치기, 더블클릭 = 이름 변경. 토글을 잠깐 미뤄 두었다가 두 번째 클릭이 오면 취소하므로 슬라이드가 깜빡이지 않는다.
  // 느린 더블클릭(미룬 토글이 이미 일어난 뒤)이면 되돌린다
  const CLICK_DELAY = 220;
  let clickTimer: ReturnType<typeof setTimeout> | undefined;
  let toggledAt = 0;
  function clickDir(e: MouseEvent) {
    if (pick(e)) { clearTimeout(clickTimer); clickTimer = undefined; return; } // 선택만 바꾼다(폴더 선택·접기 없음)
    plainClick(node.path);
    if (!arch) ctl.selectDir(node.path); // 보관된 폴더는 새 글이 만들어질 곳으로 고르지 않는다
    if (e.detail >= 2) {
      if (clickTimer) { clearTimeout(clickTimer); clickTimer = undefined; }
      else if (performance.now() - toggledAt < 700) { toggledAt = 0; toggleFolder(node.path); }
      return;
    }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { clickTimer = undefined; toggledAt = performance.now(); toggleFolder(node.path); }, CLICK_DELAY);
  }
  onDestroy(() => clearTimeout(clickTimer));
  /** 더블 클릭 = 이름 변경. 선택 조작(수식키·선택 모드)의 연타는 이름 변경으로 보지 않는다 */
  function onDblClick(e: MouseEvent) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || tsel.mode) return;
    renaming = true;
  }

  // ---- 끌어서 옮기기·순서 바꾸기 ----
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  const isSelfOrChild = (src: DocNode, destDir: string) => src.type === 'dir' && (destDir === src.path || destDir.startsWith(src.path + '/'));

  /** 폴더는 '안으로'가 가장 넓다. 폴더 앞(위 15%)만 형제 앞이고, 펼쳐진 폴더는 나머지가 '맨 앞 자식 자리(first)'다.
   * 접힌·빈 폴더는 아래 15% 만 형제 뒤이고, 열린 슬롯 위(행 밖)에 올라가도 '안으로'를 유지한다 */
  function posOf(e: DragEvent): 'before' | 'after' | 'into' | 'first' {
    const row = e.currentTarget as HTMLElement;
    const r = row.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    if (node.type !== 'dir') return y < 0.5 ? 'before' : 'after';
    if (y < 0.15) return 'before';
    if (open && node.children?.length) return 'first';
    if (y > 1) return row.classList.contains('slot-after') && !row.style.getPropertyValue('--slot-left') ? 'after' : 'into';
    return y > 0.85 ? 'after' : 'into';
  }
  // 끌기 시작 뒤 잠깐(고스트 이미지가 만들어진 다음) 끌던 항목이 있던 자리를 슬라이드로 접어 목록이 좁아지게 한다. 끝나면 되돌린다
  const LIFT_DELAY = 140;
  const LIFT_MS = 200;
  let liftTimer: ReturnType<typeof setTimeout> | undefined;
  let liftLi: HTMLElement | null = null;
  function liftSource(li: HTMLElement | null) {
    if (!li || !animOn()) return;
    liftTimer = setTimeout(() => {
      if (drag.node?.path !== node.path) return;
      liftLi = li;
      dndUi.restoreSource = () => dropSource(true);
      li.style.maxHeight = `${li.offsetHeight}px`;
      li.style.overflow = 'hidden';
      requestAnimationFrame(() => {
        li.style.transition = `max-height ${LIFT_MS}ms var(--ease-out, ease-out), opacity ${LIFT_MS}ms ease-out`;
        li.style.maxHeight = '0px';
        li.style.opacity = '0';
      });
    }, LIFT_DELAY);
  }
  function dropSource(instant = false) {
    clearTimeout(liftTimer);
    const li = liftLi;
    liftLi = null;
    if (dndUi.restoreSource) dndUi.restoreSource = null;
    if (!li) return;
    if (instant) { li.style.maxHeight = ''; li.style.overflow = ''; li.style.transition = ''; li.style.opacity = ''; return; }
    // 같은 자리에 남아 있으면 슬라이드로 다시 펼친다(옮겨졌다면 이 요소는 곧 사라진다)
    li.style.maxHeight = `${li.scrollHeight}px`;
    li.style.opacity = '';
    setTimeout(() => { li.style.maxHeight = ''; li.style.overflow = ''; li.style.transition = ''; }, LIFT_MS);
  }
  /** 지금 끌고 있는 묶음: 선택된 항목을 끌면 선택 전체, 아니면 끌던 항목 하나 */
  const dragged = (): DocNode[] => (drag.nodes?.length ? drag.nodes : drag.node ? [drag.node] : []);
  /** 끌기 모양(고스트)을 만든다. 여러 개를 끌면 개수 배지를 달아 준다 */
  function ghostOf(row: HTMLElement, count: number): HTMLElement {
    const el = row.cloneNode(true) as HTMLElement;
    el.classList.remove('stick', 'dragging', 'active', 'selected', 'picked');
    el.removeAttribute('data-path');
    el.removeAttribute('draggable');
    el.style.background = 'var(--surface-2)';
    el.style.boxShadow = 'var(--shadow)';
    el.style.borderRadius = '6px';
    if (count > 1) {
      const b = document.createElement('span');
      b.textContent = String(count);
      b.style.cssText = 'position:absolute;top:-8px;right:-6px;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:9px;background:var(--accent);color:var(--on-primary,#fff);font-size:11px;font-weight:600;line-height:18px;text-align:center;box-shadow:var(--shadow);';
      el.style.position = 'relative';
      el.appendChild(b);
    }
    return el;
  }
  function onDragStart(e: DragEvent) {
    if (renaming) { e.preventDefault(); return; }
    const grp = selUi.group(node);
    drag.nodes = grp.length > 1 ? grp : [];
    drag.node = node;
    e.dataTransfer?.setData('text/plain', grp.length > 1 ? grp.map((n) => n.name).join('\n') : node.name);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    const row = e.currentTarget as HTMLElement;
    const r = row.getBoundingClientRect();
    // 끌기 이미지는 커서 바로 위에 뜨게 한다(행 높이만큼 위). 커서 밑에 있으면 놓을 폴더의 이름·강조를 가린다.
    // 여러 개를 끌 때는 배지를 단 복제본을 쓴다
    const lift = r.height + 4;
    if (e.dataTransfer) {
      const img = ghostOf(row, grp.length);
      Object.assign(img.style, { position: 'fixed', top: '-1000px', left: '0', width: `${r.width}px`, height: `${r.height}px`, margin: '0', opacity: '0.92' });
      document.body.appendChild(img);
      e.dataTransfer.setDragImage(img, e.clientX - r.left, lift);
      setTimeout(() => img.remove(), 0);
    }
    // 놓을 때 날려 보낼 고스트: 끌기 시작 시점의 행 모양을 복제해 두고(곧 목록에서 접힌다), 잡은 위치를 기억한다
    if (animOn()) {
      dndUi.ghost = { el: ghostOf(row, grp.length), dx: e.clientX - r.left, dy: lift, width: r.width, height: r.height };
    }
    liftSource(row.closest('li'));
  }
  function onDragEnd(keepGap = false) { dndUi.ghost = null; drag.node = null; drag.nodes = []; drag.hint = ''; dndUi.pos = ''; if (!keepGap) dndUi.indicate(null, ''); clearTimeout(hoverTimer); dropSource(); }
  function onDragOver(e: DragEvent) {
    const src = drag.node;
    if (!src || arch) return; // 보관됨 구역에는 놓을 수 없다
    const srcs = dragged();
    if (srcs.some((s) => s.path === node.path)) return; // 끌던 항목(묶음의 구성원)에게는 놓을 수 없다
    const pos = posOf(e);
    const dest = pos === 'into' || pos === 'first' ? node.path : parent;
    if (srcs.some((s) => isSelfOrChild(s, dest))) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    dndUi.pos = pos;
    dndUi.indicate(e.currentTarget as HTMLElement, pos);
    const where = dest ? `'${dest}' 폴더` : '최상위';
    const many = srcs.length > 1 ? `선택한 ${srcs.length}개를 ` : '';
    // 안내 줄은 위치가 선만으로 알 수 없는 경우에만 쓴다(같은 문장이면 다시 대입해도 화면은 바뀌지 않는다)
    if (pos === 'into') drag.hint = `${many}'${node.name}' 폴더 맨 끝에 넣습니다`;
    else if (pos === 'first') drag.hint = `${many}'${node.name}' 폴더 맨 앞에 넣습니다`;
    else if (srcs.some((s) => dirOf(s) !== dest)) drag.hint = `${many}${where}로 옮깁니다`;
    else drag.hint = '';
    // 접힌 폴더 위에 잠깐 머물면 펼친다
    clearTimeout(hoverTimer);
    if (node.type === 'dir' && pos === 'into' && isCollapsed(node.path)) hoverTimer = setTimeout(() => expandFolder(node.path), 250);
  }
  function onDragLeave() { clearTimeout(hoverTimer); } // 표시는 목록을 벗어날 때(DocTree)·놓을 때 거둔다 — 행 사이를 지날 때 깜빡이지 않게
  // 놓은 자리: 형제 사이면 슬롯이 열려 있던 곳(아직 덜 열렸으면 열릴 자리), 폴더 안이면 그 폴더 행
  function landingRect(row: HTMLElement, pos: 'before' | 'after' | 'into' | 'first'): FlyRect {
    const r = row.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(row).marginTop) || 0;
    const top = pos === 'before' ? r.top - gap : pos === 'after' ? r.bottom : r.top;
    return { left: r.left, top, width: r.width, height: r.height };
  }
  /** 고스트를 놓은 위치에서 들어갈 자리로 날려 보낸다. 자리에 새로 그려진 실제 행은 고스트가 앉을 때까지 숨긴다(원래 자리에서 옮겨 오는 효과는 쓰지 않는다) */
  async function flyToLanding(ghost: NonNullable<typeof dndUi.ghost>, at: { x: number; y: number }, to: FlyRect, into: boolean, newPath: string, keepGap: boolean) {
    const from: FlyRect = { left: at.x - ghost.dx, top: at.y - ghost.dy, width: ghost.width, height: ghost.height };
    let flying = true;
    let real: HTMLElement | null = null;
    // 옮긴 항목이 트리에 새로 그려지는 시점은 서버 응답에 따라 다르므로, 나는 동안 계속 찾아서 나타나는 즉시 숨긴다
    const hideReal = () => {
      if (!flying) return;
      if (!real) real = document.querySelector<HTMLElement>(`.row[data-path="${CSS.escape(newPath)}"]`);
      if (real) { real.style.visibility = 'hidden'; if (keepGap) { keepGap = false; dndUi.indicate(null, ''); } } // 새 행이 그려졌으니 열어 둔 슬롯을 거둔다
      requestAnimationFrame(hideReal);
    };
    requestAnimationFrame(hideReal);
    await flyGhost(ghost.el, from, to, into);
    flying = false;
    if (keepGap) dndUi.indicate(null, '');
    if (real) (real as HTMLElement).style.visibility = '';
  }
  async function onDrop(e: DragEvent) {
    if (arch) return;
    const src = drag.node;
    const srcs = dragged();
    const many = srcs.length > 1;
    const pos = dndUi.pos || posOf(e);
    const row = e.currentTarget as HTMLElement;
    const ghost = dndUi.ghost;
    const at = { x: e.clientX, y: e.clientY };
    const into = pos === 'into' || pos === 'first';
    // 폴더 안쪽에 슬롯이 열려 있으면 고스트는 그 슬롯으로 날아간다(없으면 폴더 행으로)
    const slotAt = into ? dndUi.slotRect() : null;
    const landing = slotAt ?? landingRect(row, pos);
    const dest = into ? node.path : parent;
    const srcDir = src ? dirOf(src) : '';
    // 이 폴더로 실제 옮길 항목(이미 그 폴더에 있는 것은 뺀다)
    const movable = movableTo(srcs, dest);
    // 다른 폴더로 옮길 때는 새 행이 그려질 때까지 슬롯을 열어 둔다. 같은 폴더 안이면 이미 펼쳐진 자리에 바로 앉도록
    // 끌던 항목의 접힘과 슬롯을 한꺼번에 거둬, 주변 행이 다시 움직이지 않게 한다
    const ok = !!src && !srcs.some((s) => s.path === node.path || isSelfOrChild(s, dest));
    const keepGap = ok && (!into || !!slotAt) && movable.length > 0;
    if (ok && !keepGap) dndUi.restoreSource?.();
    onDragEnd(keepGap);
    if (!src || !ok) return;
    e.preventDefault();
    e.stopPropagation();
    dndUi.moving = true; // 옮기기는 삭제·삽입 효과 대신 고스트가 날아가는 효과로 보인다
    setTimeout(() => { dndUi.moving = false; }, 1200);
    if (ghost) void flyToLanding(ghost, at, landing, into, `${dest ? dest + '/' : ''}${(movable[0] ?? src).name}`, keepGap);
    // 놓을 자리의 순서를 옮기기 '전에' 기록한다. 옮긴 뒤에 기록하면 새 폴더에서 맨 끝에 먼저 나타났다가 제자리로 넘어온다.
    // 폴더 안으로 넣으면 그 폴더 맨 끝에, 형제 사이에 놓으면 그 자리에 끼워 넣는다. 글·폴더 혼합, 여러 개도 상대 순서를 유지한다
    const names = srcs.map((s) => s.name);
    const current = siblings(dest); // 놓기 직전 화면에 보이던 순서(아직 옮기기 전이면 옮길 항목이 없다)
    const head = pos === 'first' ? current.find((n) => !names.includes(n)) : undefined; // 폴더 맨 앞에 넣을 때 그 앞에 서게 될 항목
    if (many) {
      const cur = [...current, ...names.filter((n) => !current.includes(n))];
      if (into) moveManyInOrder(dest, cur, names, head);
      else {
        const sib = cur.filter((n) => !names.includes(n));
        const idx = sib.indexOf(node.name);
        moveManyInOrder(dest, cur, names, pos === 'before' ? node.name : sib[idx + 1]);
      }
    } else if (into) moveInOrder(dest, current, src.name, head);
    else {
      const sib = current.filter((n) => n !== src.name);
      const idx = sib.indexOf(node.name);
      moveInOrder(dest, current, src.name, pos === 'before' ? node.name : sib[idx + 1]);
    }
    if (many) { if (movable.length) await selUi.moveNodes(movable, dest); }
    else if (dest !== srcDir) await ctl.move(src, dest);
  }
</script>

<li role="none" class:child={depth > 0} class:file={node.type === 'file'} class:last class:picking={tsel.mode} style:--p={depth - 1} in:insFx|global={{ collapse: true }} out:rmFx|global={{ collapse: true }}>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="row"
    class:active={node.type === 'file' && ctl.isActive(node)}
    class:selected={node.type === 'dir' && ctl.selectedDir() === node.path}
    class:picked
    class:dragging={drag.node?.path === node.path || !!drag.nodes?.some((n) => n.path === node.path)}
    class:stick
    data-path={node.path}
    style:--d={depth}
    style:padding-left="{8 + depth * 14}px"
    oncontextmenu={(e) => openContextMenu(e, menuItems)}
    use:longPress={() => menuItems}
    draggable={!renaming && !arch}
    ondragstart={onDragStart}
    ondragend={() => onDragEnd()}
    ondragover={onDragOver}
    ondragleave={onDragLeave}
    ondrop={onDrop}
    role="presentation"
  >
    {#if renaming}
      <span class="name">
        <span class="twisty"></span>
        {#if node.type === 'dir'}<Folder size={15} class="ico" />{:else}<FileText size={15} class="ico" />{/if}
        <RenameInput value={shownName}
          onCommit={(v, byKey) => { renaming = false; if (byKey) kbUi.expectRefocus(); void ctl.rename(node, v); }}
          onCancel={(byKey) => { renaming = false; if (byKey) void tick().then(() => nameEl?.focus()); }} />
      </span>
    {:else if node.type === 'dir'}
      <div class="name" bind:this={nameEl} role="treeitem" tabindex={treeKb.stop === node.path ? 0 : -1} aria-level={depth + 1} aria-expanded={open} aria-selected={selActive ? picked : ctl.selectedDir() === node.path}
        ondblclick={onDblClick} onclick={clickDir} onfocus={onFocus} onkeydown={(e) => key(e, () => { moveAnchor(node.path); ctl.selectDir(node.path); toggleFolder(node.path); })}
        use:tip={{ title: node.name, lines: ['선택한 폴더에 새 문서가 만들어집니다'], ...ROW_TIP }}>
        {#if tsel.mode}<input class="pick-box" type="checkbox" checked={picked} tabindex="-1" aria-hidden="true" />{/if}
        <span class="twisty">{#if open}<ChevronDown size={14} />{:else}<ChevronRight size={14} />{/if}</span>
        {#if open}<FolderOpen size={15} class="ico" />{:else}<Folder size={15} class="ico" />{/if}
        <span class="label">{#each parts as p}{#if p.hit}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}</span>
        {#if arch && depth === 0 && parent}<span class="from">{parent}</span>{/if}
      </div>
    {:else}
      <div class="name" bind:this={nameEl} role="treeitem" tabindex={treeKb.stop === node.path ? 0 : -1} aria-level={depth + 1} aria-selected={selActive ? picked : ctl.isActive(node)} aria-current={ctl.isActive(node) ? 'page' : undefined}
        ondblclick={onDblClick} onclick={openFile} onfocus={onFocus} onkeydown={(e) => key(e, () => openFile())}
        use:tip={{ title: shownName, lines: ctl.tipLines(node), ...ROW_TIP }}>
        {#if tsel.mode}<input class="pick-box" type="checkbox" checked={picked} tabindex="-1" aria-hidden="true" />{/if}
        <span class="twisty"></span>
        <FileText size={15} class="ico" />
        <span class="label">{#each parts as p}{#if p.hit}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}</span>
        {#if arch && depth === 0 && parent}<span class="from">{parent}</span>{/if}
        {#if ctl.isDirty(node)}<span class="dot" use:tip={'저장 안 됨'}>●</span>{/if}
      </div>
    {/if}
    {#if !renaming}
      <!-- 행 단추는 Tab 정지점에서 뺀다(트리는 정지점 하나, 키보드는 F2·Delete·메뉴 키). 모바일(≤720px)에서는 항상 보인다 -->
      <span class="ops">
        {#if node.type === 'dir' && !arch}
          <button tabindex="-1" use:tip={'새 문서'} aria-label="새 문서" onclick={() => ctl.createDoc(node.path)}><FilePlus size={14} /></button>
          <button tabindex="-1" use:tip={'새 폴더'} aria-label="새 폴더" onclick={() => ctl.createFolder(node.path)}><FolderPlus size={14} /></button>
        {/if}
        <button tabindex="-1" use:tip={'메뉴'} aria-label="{shownName} 메뉴" aria-haspopup="menu" onclick={(e) => openMenuFrom(e.currentTarget)}><Ellipsis size={14} /></button>
      </span>
    {/if}
  </div>
  {#if node.type === 'dir' && open && node.children?.length}
    <ul class="kids" role="group" style:--d={depth} transition:slideFx>
      {#each node.children as child, i (child.path)}
        <TreeNode node={child} depth={depth + 1} {filter} {drag} {siblings} {fx} {arch} last={i === node.children.length - 1} />
      {/each}
    </ul>
  {/if}
</li>

<style>
  .row { position: relative; }
  /* 끌어서 순서를 바꿀 때 놓을 자리에 빈 슬롯을 여는 슬라이드: 대상 행이 한 행만큼 비켜 서고, 비워진 자리에 점선 상자를 보인다.
   * 상자는 행의 ::before/::after 라 슬롯 위에 놓아도 같은 행이 이벤트를 받는다 */
  :global(.tree.dnd) .row { transition: margin 170ms var(--ease-out, cubic-bezier(0.2, 0.8, 0.2, 1)); }
  .row:global(.slot-before) { margin-top: var(--row-h, 28px); }
  /* 폴더 안쪽 슬롯(놓으면 폴더 맨 끝에 들어간다): 자식 들여쓰기 위치에서 시작한다 */
  .row:global(.slot-after[style*="--slot-left"])::after, .row:global(.slot-before[style*="--slot-left"])::before { left: var(--slot-left); }
  /* 끌어 넣을 폴더: 행을 진하게, 폴더 범위(자식 영역)에 옅은 색을 입혀 목록이 길어도 어느 폴더인지 알아본다 */
  li:global(.drop-target) > .row, li:global(.drop-target) > .row.stick { background: var(--accent-soft); }
  li:global(.drop-target) > .row .label { font-weight: 600; color: var(--primary); }
  li:global(.drop-target) > .kids { background: color-mix(in srgb, var(--accent) 7%, transparent); border-radius: 0 0 8px 8px; }
  .from { flex: none; margin-left: 6px; max-width: 8em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--muted); }
  .row:global(.slot-after) { margin-bottom: var(--row-h, 28px); }
  .row:global(.slot-before)::before, .row:global(.slot-after)::after {
    content: ''; position: absolute; left: 0; right: 0; height: var(--row-h, 28px); box-sizing: border-box;
    border: 3px solid transparent; background: var(--accent-soft); background-clip: padding-box; outline: 1px dashed var(--accent); outline-offset: -4px;
    border-radius: 8px; animation: slot-in 170ms ease-out; pointer-events: auto;
  }
  .row:global(.slot-before)::before { top: calc(-1 * var(--row-h, 28px)); }
  .row:global(.slot-after)::after { bottom: calc(-1 * var(--row-h, 28px)); }
  @keyframes slot-in { from { opacity: 0; } to { opacity: 1; } }
  .name { cursor: pointer; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  .name:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: 4px; }
  .row.dragging { opacity: 0.45; }
  /* 열린 글: 은은한 강조색 배경 + 굵은 글씨(막대·테두리 없이). 선택한 폴더: 배경 없이 굵게 + 강조 글자색 */
  .row.active { background: var(--accent-soft); }
  .row.active .label { font-weight: 600; color: var(--text); }
  .row.selected { background: transparent; }
  /* 위에 붙는(sticky) 행은 어떤 상태에서도 불투명해야 한다. 투명하면 아래로 스크롤되는 행이 비쳐 보인다 */
  .row.stick.selected { background: var(--stick-bg, var(--surface)); }
  .row.selected .label { font-weight: 600; color: var(--primary); }
  .row.selected:hover, .row.selected:focus-within, .row.stick.selected:hover { background: var(--hover); }
  /* 다중 선택된 행: 강조색 윤곽 + 배경(열린 글 .active 는 배경만, 새 글 폴더 .selected 는 굵은 글씨라 윤곽이 있으면 선택된 것으로 구분된다) */
  .row.picked, .row.picked:hover, .row.picked:focus-within { background: color-mix(in srgb, var(--accent) 16%, transparent); box-shadow: inset 0 0 0 2px var(--accent); }
  .row.stick.picked, .row.stick.picked:hover, .row.stick.picked:focus-within { background: color-mix(in srgb, var(--accent) 16%, var(--stick-bg, var(--surface))); }
  /* 선택 모드: 체크박스가 들여쓰기 연결선이 지나는 자리에 놓이므로, 상자를 선 위에 그리고 가로 연결선은 그리지 않는다 */
  .pick-box { flex: none; position: relative; z-index: 2; width: 15px; height: 15px; margin: 0 2px 0 0; accent-color: var(--primary); pointer-events: none; }
  li.picking::after { display: none; }

  /* 들여쓰기 연결선: 부모 폴더의 펼침 화살표 아래로 세로선을 내리고, 항목마다 가로로 꺾어 붙인다(├). 같은 폴더의 마지막 항목에서는
   * 세로선이 행 가운데에서 끝나 범위의 끝을 알린다(└). 행은 position:relative 라 배경이 선을 덮으므로 선을 행 위(z-index 1)에 그린다.
   * 선은 자식 글자 왼쪽 여백에 있어 글자를 가리지 않는다 */
  li { position: relative; }
  li.child::before, li.child::after { content: ''; position: absolute; z-index: 1; pointer-events: none; background: var(--guide, var(--border)); }
  li.child::before { left: calc(19px + var(--p, 0) * 14px); top: 0; bottom: 0; width: 1px; }
  li.child.last::before { bottom: auto; height: calc(var(--row-h, 28px) / 2); }
  li.child::after { left: calc(19px + var(--p, 0) * 14px); top: calc(var(--row-h, 28px) / 2); width: 7px; height: 1px; }
  /* 파일은 펼침 화살표 자리가 비어 있어 아이콘이 멀리 있으므로 가로선을 아이콘 바로 앞까지 잇는다 */
  li.child.file::after { width: 19px; }
  .kids { position: relative; }

  /* 스크롤하면 펼친 폴더 이름이 위에 남는다. 위 단계 폴더 아래에 쌓이도록 단계 × 행 높이만큼 내려 붙인다 */
  .row.stick { position: sticky; top: calc(var(--d) * var(--row-h, 28px)); z-index: calc(20 - var(--d)); background: var(--stick-bg, var(--surface));
    /* 행 높이가 소수(iPad 등)여서 쌓인 행 사이에 생기는 가는 틈을 같은 색 1px 로 메운다 */
    box-shadow: 0 1px 0 0 var(--stick-bg, var(--surface)); }
  .row.stick:hover, .row.stick:focus-within { background: var(--hover); }
  .label :global(mark) { background: color-mix(in srgb, var(--accent) 30%, transparent); color: inherit; border-radius: 2px; padding: 0; }
</style>

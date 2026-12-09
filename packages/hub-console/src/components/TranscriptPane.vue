<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { ChatDotRound, Refresh } from "@element-plus/icons-vue";
import BlockCard from "./BlockCard.vue";
import ChatComposer from "./ChatComposer.vue";
import { useRunningSessions } from "../composables/useRunningSessions.js";
import { useViewport } from "../composables/useViewport.js";
import {
  getTranscript,
  type SessionSummary,
  type TranscriptItem,
} from "../api.js";

const props = defineProps<{ session: SessionSummary | null }>();
const emit = defineEmits<{ jumpSubagent: [subagentId: string] }>();

const { isCompact, isNarrow } = useViewport();
const running = useRunningSessions();
/** 008 FR-208-007：state 由 running 轮合并注入（Viewer 层），active ⇒ 执行中。 */
const isRunning = computed(() => props.session?.state === "active");
/** 203：窄屏下 composer 默认收起为浮动按钮，点击后以 bottom sheet 浮层展开。 */
const composerOpen = ref(false);

const items = ref<TranscriptItem[]>([]);
const hasMore = ref(false);
const loading = ref(false);
const error = ref("");
const unavailable = ref(false);
const scrollEl = ref<HTMLElement | null>(null);
const sentinelEl = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;
let requestedCursor: number | null = null;

/** 008 FR-208-011：按 seq 的折叠态（Set 经 reactive 代理，可参与模板追踪）。 */
const collapsed = reactive(new Set<number>());
/** 用户手动切换过的 seq：默认规则只在初始化时生效，手动操作后不再被覆盖。 */
const userToggled = new Set<number>();

const sortedItems = computed(() => [...items.value].sort((a, b) => a.seq - b.seq));

/** 008 FR-208-011：role=tool 或含 toolCall/toolResult 块的 turn 默认收起，其余默认展开。 */
function isToolTurn(item: TranscriptItem): boolean {
  if (item.role === "tool") return true;
  return item.blocks.some((block) => block.kind === "toolCall" || block.kind === "toolResult");
}

/** 新条目进入时对未手动操作过的 turn 应用默认折叠态（补入的更早记录同样适用）。 */
function applyDefaultCollapsed(): void {
  for (const item of sortedItems.value) {
    if (userToggled.has(item.seq)) continue;
    if (isToolTurn(item)) collapsed.add(item.seq);
    else collapsed.delete(item.seq);
  }
}

function toggle(seq: number): void {
  userToggled.add(seq);
  if (collapsed.has(seq)) collapsed.delete(seq);
  else collapsed.add(seq);
}

function resetState(): void {
  items.value = [];
  hasMore.value = false;
  error.value = "";
  unavailable.value = false;
  requestedCursor = null;
}

async function loadTail(): Promise<void> {
  if (!props.session) return;
  resetState();
  loading.value = true;
  try {
    const page = await getTranscript(props.session.id);
    items.value = page.items;
    hasMore.value = page.hasMore;
    requestedCursor = page.oldestSeq || null;
    unavailable.value = false;
    applyDefaultCollapsed();
    await nextTick();
    if (scrollEl.value) scrollEl.value.scrollTop = scrollEl.value.scrollHeight;
  } catch (cause) {
    handleError(cause);
  } finally {
    loading.value = false;
  }
}

async function loadOlder(): Promise<void> {
  if (!props.session || loading.value || !hasMore.value || !requestedCursor) return;
  const cursor = requestedCursor;
  if (cursor === null) return;
  loading.value = true;
  const beforeHeight = scrollEl.value?.scrollHeight ?? 0;
  try {
    const page = await getTranscript(props.session.id, cursor);
    const existingIds = new Set(items.value.map((item) => item.seq));
    const merged = [...page.items.filter((item) => !existingIds.has(item.seq)), ...items.value];
    items.value = merged;
    hasMore.value = page.hasMore;
    requestedCursor = page.oldestSeq || null;
    applyDefaultCollapsed();
    await nextTick();
    if (scrollEl.value) {
      const delta = scrollEl.value.scrollHeight - beforeHeight;
      scrollEl.value.scrollTop = delta;
    }
  } catch (cause) {
    handleError(cause);
  } finally {
    loading.value = false;
  }
}

function handleError(cause: unknown): void {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (message.startsWith("404")) {
    unavailable.value = true;
  } else {
    error.value = message;
  }
}

function setupObserver(): void {
  teardownObserver();
  if (!sentinelEl.value || !scrollEl.value) return;
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadOlder();
    },
    { root: scrollEl.value, rootMargin: "120px" },
  );
  observer.observe(sentinelEl.value);
}

function teardownObserver(): void {
  observer?.disconnect();
  observer = null;
}

/** 007：composer 发送完成后刷新正文尾部；203：窄屏下同时收起浮层（仅 completed 会触发 sent）。 */
function onComposerSent(): void {
  composerOpen.value = false;
  void loadTail();
}

/** 008 FR-208-010：选中会话为执行中且 liveEntries 有新增时跟踪已展示增量数（防重复重拉）。 */
const liveSeenCount = ref(0);

watch(
  () => props.session?.id,
  (id, oldId) => {
    composerOpen.value = false; // 切会话浮层复位（FR-203-020）
    liveSeenCount.value = 0;
    if (id && id !== oldId) void loadTail();
  },
);

watch(
  [() => running.items.value, running.liveVersion, () => props.session?.id],
  () => {
    const session = props.session;
    if (!session || session.state !== "active") return;
    const live = running.liveEntries.get(session.id);
    const count = live?.length ?? 0;
    if (count === 0 || count <= liveSeenCount.value) return;
    liveSeenCount.value = count;
    const scrollTop = scrollEl.value?.scrollTop ?? 0;
    void loadTail().then(() => {
      nextTick(() => {
        if (scrollEl.value) scrollEl.value.scrollTop = scrollTop;
      });
    });
  },
);

// 视口断点跨越（含 compact 内旋转导致的 isNarrow 切换）后收起浮层，避免旋转后浮层遮挡新布局；
// 进入宽屏时浮层 class 不参与渲染，复位也无副作用。
watch([isCompact, isNarrow], () => {
  composerOpen.value = false;
});

// Esc 关闭 composer 浮层：仅 compact 且浮层打开时生效，避免吞掉宽屏/侧栏的按键语义。
function onComposerKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && isCompact.value && composerOpen.value) {
    composerOpen.value = false;
  }
}

onMounted(() => window.addEventListener("keydown", onComposerKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onComposerKeydown));

watch(sentinelEl, () => setupObserver());

onBeforeUnmount(teardownObserver);

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString();
}
</script>

<template>
  <div class="transcript-pane">
    <template v-if="session">
      <div class="transcript-header">
        <div class="transcript-header__main">
          <h2 class="transcript-title" :title="session.title ?? session.id">
            <span class="transcript-title__icon">{{ isRunning ? "👁️‍🗨️" : "💬" }}</span>{{ session.title || session.id }}
          </h2>
          <div class="transcript-meta">
            <el-tag v-if="isRunning" type="primary" size="small">执行中</el-tag>
            <el-tag size="small" effect="plain">{{ session.hostId }}</el-tag>
            <el-tag size="small" type="success" effect="plain">{{ session.agentId.slice(0, 20) }}</el-tag>
            <span :title="session.cwd">📂 {{ session.cwd }}</span>
            <span>{{ session.entryCount }} entries</span>
          </div>
        </div>
        <el-button
          class="transcript-refresh"
          size="small"
          :loading="loading"
          :aria-label="`刷新 ${session.title || session.id} 正文`"
          @click="() => void loadTail()"
        >
          <el-icon><Refresh /></el-icon>刷新
        </el-button>
      </div>

      <div ref="scrollEl" class="transcript-scroll">
        <div ref="sentinelEl" class="scroll-sentinel">
          <el-button v-if="hasMore" text :loading="loading" @click="loadOlder">加载更早记录</el-button>
          <span v-else-if="sortedItems.length > 0" class="sentinel-done">— 已到最早记录 —</span>
        </div>

        <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
        <el-empty v-if="unavailable" description="会话镜像内容不可用（文件缺失或未完成同步）" />
        <el-empty v-else-if="!loading && sortedItems.length === 0" description="该会话暂无上下文条目" />

        <div v-for="item in sortedItems" :key="item.seq" class="turn">
          <div class="turn-meta" role="button" :aria-expanded="!collapsed.has(item.seq)" @click.stop="toggle(item.seq)">
            <span class="turn-collapse">{{ collapsed.has(item.seq) ? "▸" : "▾" }}</span>
            <span class="turn-seq">#{{ item.seq }}</span>
            <el-tag size="small" effect="plain">{{ item.role ?? item.type }}</el-tag>
            <span class="turn-time">{{ formatTime(item.ts) }}</span>
          </div>
          <div v-show="!collapsed.has(item.seq)" class="turn-body">
            <BlockCard
              v-for="(block, index) in item.blocks"
              :key="`${item.seq}-${index}`"
              :block="block"
              @jump-subagent="emit('jumpSubagent', $event)"
            />
          </div>
        </div>
      </div>
      <!-- 007：会话底部聊天下发输入框；203：窄屏浮层化（v-show 保活，避免切会话外的重建） -->
      <button
        v-if="isCompact && !composerOpen"
        type="button"
        class="fab fab--composer"
        aria-label="打开聊天输入"
        @click="composerOpen = true"
      >
        <el-icon :size="22"><ChatDotRound /></el-icon>
      </button>
      <div
        v-if="isCompact && composerOpen"
        class="composer-backdrop"
        aria-hidden="true"
        @click="composerOpen = false"
      />
      <ChatComposer
        :class="['composer-sheet', { 'composer-sheet--open': !isCompact || composerOpen }]"
        :role="isCompact ? 'dialog' : undefined"
        :aria-modal="isCompact ? true : undefined"
        aria-label="聊天输入"
        :session="session"
        @sent="onComposerSent"
      />
    </template>

    <el-empty v-else description="请在左侧选择会话" class="center-empty" />
  </div>
</template>

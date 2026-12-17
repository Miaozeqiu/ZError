<template>
  <div class="sidebar">

    
    <nav class="sidebar-nav" aria-label="主导航">
      <button
        class="nav-item"
        @click="$emit('navigate', 'home')"
        type="button"
        :aria-current="activeTab === 'home' ? 'page' : undefined"
        aria-label="首页"
        title="首页"
      >
        <!-- 服务未启动：完整图标，无动画 -->
        <svg v-if="!serverRunning" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" width="20" height="20">
          <path d="M1007.906287 7.197189C1001.808668 2.998829 994.811402 0.799688 987.214369 0.799688 980.616947 0.799688 974.619289 2.499024 968.921515 5.997657L18.89262 554.083561C5.897696 561.380711-0.199922 572.576337 0.599766 587.870363c0.99961 15.69387 8.696603 26.18977 22.791097 31.4877l216.415463 88.765326c5.597813 2.299102 11.995314 1.199531 16.493557-2.698945l602.864506-521.796174-478.912925 586.970715c-9.296369 11.395549-14.394377 25.689965-14.394377 40.484186v176.33112c0 7.696993 2.299102 14.594299 6.697384 20.891839 4.298321 6.397501 10.196017 10.695822 17.393206 13.394768 3.598594 1.499414 7.796954 2.299102 12.695041 2.299102 11.795392 0 21.091761-4.19836 27.989066-13.094885L553.883639 860.663803c8.896525-10.895744 23.790707-14.594299 36.785631-9.296368l236.707536 96.762202c4.898087 1.899258 9.496291 2.898868 13.69465 2.898867 6.397501 0 12.395158-1.699336 17.693089-4.598203 10.196017-6.097618 16.393596-14.69426 18.292854-25.689965l146.142913-876.957439c2.299102-15.194065-2.598985-27.489262-15.294025-36.585708zM236.707536 637.650918L99.561109 581.372901l606.563061-349.963295-469.416634 406.241312zM819.679813 875.757907l-226.711441-92.563842-32.787193-13.394768c-6.497462-2.698946-13.994533-0.799688-18.392815 4.698165l-22.491214 27.389301L429.832097 910.944162v-77.169855c0-14.69426 5.098009-28.988676 14.394377-40.484186l438.5287-537.590004 50.480281-61.775869L819.679813 875.757907z" fill="currentColor"/>
        </svg>
        <!-- 服务已启动：简化图标，缓慢漂浮动画 -->
        <svg v-else class="fly-icon" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" width="20" height="20">
          <path d="M1023.200312 43.682936L877.057399 920.640375c-1.899258 10.995705-8.096837 19.592347-18.292854 25.689965-5.29793 2.898868-11.295588 4.598204-17.693089 4.598204-4.19836 0-8.796564-0.99961-13.69465-2.898868l-236.707536-96.762202c-12.994924-5.29793-27.889106-1.499414-36.785631 9.296368l-123.251855 150.341273c-6.897306 8.796564-16.293635 13.094885-27.989066 13.094885-4.898087 0-9.096447-0.799688-12.695041-2.299102-7.197189-2.698946-12.994924-6.997267-17.393206-13.394768-4.398282-6.29754-6.697384-13.194846-6.697384-20.891839V811.083171c0-14.794221 5.098009-28.988676 14.394377-40.484186l478.912925-587.070676-602.864506 521.796174c-4.598204 3.898477-10.995705 4.998048-16.493557 2.698945L23.390863 619.358063C9.296369 614.060133 1.599375 603.664194 0.599766 587.870363c-0.799688-15.194065 5.29793-26.489652 18.292854-33.786802L968.921515 5.997657c5.797735-3.498633 11.795392-5.098009 18.292854-5.098008 7.696993 0 14.594299 2.199141 20.691918 6.397501 12.695041 8.996486 17.593128 21.291683 15.294025 36.385786z" fill="currentColor"/>
        </svg>
      </button>
      
      <button
        class="nav-item"
        @click="$emit('navigate', 'questions')"
        type="button"
        :aria-current="activeTab === 'questions' ? 'page' : undefined"
        aria-label="题库"
        title="题库"
      >
        <svg t="1774430153065" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" width="20" height="20">
          <path d="M418.688 133.333333a122.666667 122.666667 0 0 1 93.013333 42.666667H785.066667a186.666667 186.666667 0 0 1 186.581333 181.162667l0.085333 5.504v17.92h-0.256c0.170667 1.429333 0.256 2.88 0.256 4.373333V789.333333a186.666667 186.666667 0 0 1-186.666666 186.666667H238.933333A186.666667 186.666667 0 0 1 52.266667 789.333333V320a186.666667 186.666667 0 0 1 186.666666-186.666667z m0 74.666667H238.933333A112 112 0 0 0 126.933333 320v469.333333c0 61.866667 50.133333 112 112 112h546.133334c61.866667 0 112-50.133333 112-112V422.272H615.04a122.666667 122.666667 0 0 1-113.834667-76.992l-1.834666-4.842667-35.413334-100.416a48 48 0 0 0-45.269333-32.021333zM448 688a37.333333 37.333333 0 0 1 3.072 74.538667L448 762.666667h-170.666667a37.333333 37.333333 0 0 1-3.072-74.538667L277.333333 688h170.666667z m337.066667-437.333333H546.88l22.912 64.917333a48 48 0 0 0 41.685333 31.914667l3.562667 0.128 281.024-0.021334a112.021333 112.021333 0 0 0-106.389333-96.853333l-4.608-0.085333z" fill="currentColor"/>
        </svg>
      </button>

      <button
        class="nav-item"
        @click="$emit('navigate', 'campus')"
        type="button"
        :aria-current="activeTab === 'campus' ? 'page' : undefined"
        aria-label="校园题库"
        title="校园题库"
      >
        <svg width="20" height="20" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
          <path d="M309.312 384a32 32 0 0 1 32-32h128a32 32 0 1 1 0 64h-128a32 32 0 0 1-32-32zM309.312 554.688a32 32 0 0 1 32-32h128a32 32 0 1 1 0 64h-128a32 32 0 0 1-32-32z" fill="currentColor"/>
          <path d="M568.704 147.776L351.04 84.48C303.488 70.784 264.32 59.392 232.832 55.168c-32.96-4.416-64.192-1.92-90.88 19.008-26.368 20.8-36.736 50.688-41.408 84.16C96 190.656 96 232.64 96 284.096v622.592h-10.688a32 32 0 0 0 0 64h853.376a32 32 0 1 0 0-64H928V615.808c0-28.992 0-53.504-2.304-73.536-2.496-21.184-7.872-40.64-20.928-58.176-12.992-17.472-30.08-28.224-49.728-36.672-18.432-8-41.92-15.04-69.76-23.36l-70.592-21.184v-56.192c0-30.72 0-56.512-2.368-77.44-2.56-22.144-8-42.24-21.12-60.352-13.312-18.112-30.784-29.184-51.008-37.76-18.944-8.128-43.008-15.104-71.488-23.36z m145.92 321.92l50.56 15.104c30.016 9.024 49.92 15.04 64.512 21.376 13.888 5.952 19.904 10.944 23.744 16.128 3.84 5.184 6.912 12.352 8.64 27.392 1.92 15.872 1.92 36.608 1.92 67.968v289.024h-149.312V469.696z m-64 436.992H544v-97.92c0-18.496 0-35.392-1.856-49.216-2.048-15.104-6.848-31.168-20.032-44.352-13.184-13.184-29.184-17.984-44.352-20.032a395.904 395.904 0 0 0-49.216-1.856H382.08c-18.432 0-35.392 0-49.152 1.92-15.168 1.984-31.232 6.784-44.416 19.968-13.184 13.184-17.92 29.248-20.032 44.352-1.792 13.824-1.792 30.72-1.792 49.216v97.92H160V286.592c0-54.528 0.064-92.032 3.904-119.424 3.776-26.688 10.24-36.864 17.664-42.688 7.04-5.568 17.536-9.216 42.752-5.888 26.112 3.52 60.672 13.44 111.36 28.16l213.376 61.952c30.72 8.96 51.072 14.848 66.048 21.248 14.08 6.016 20.288 11.136 24.32 16.768 4.224 5.696 7.424 13.568 9.28 29.696 1.92 16.896 1.92 39.04 1.92 72.128v558.08z m-170.624 0H330.688v-96c0-21.056 0-33.6 1.28-42.56a30.08 30.08 0 0 1 1.536-7.104l0.192-0.32v-0.128l0.064-0.128h0.128a30.592 30.592 0 0 1 7.552-1.792c8.96-1.28 21.568-1.28 42.56-1.28h42.688c20.992 0 33.536 0 42.56 1.28a30.592 30.592 0 0 1 7.552 1.728l0.128 0.192 0.064 0.128 0.128 0.32a30.016 30.016 0 0 1 1.6 7.04c1.216 9.024 1.28 21.568 1.28 42.624v96z" fill="currentColor"/>
        </svg>
      </button>

      <button
        class="nav-item"
        @click="$emit('navigate', 'study')"
        type="button"
        :aria-current="activeTab === 'study' ? 'page' : undefined"
        aria-label="学习"
        title="学习"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M8 7h8M8 11h5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
        </svg>
      </button>

      <button
        class="nav-item"
        @click="$emit('navigate', 'agent')"
        type="button"
        :aria-current="(activeTab === 'agent' || activeTab === 'import-tasks') ? 'page' : undefined"
        aria-label="Agent"
        title="Agent"
      >
        <svg width="20" height="20" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
          <path d="M469.333333 42.666667v42.666666H298.666667a128 128 0 0 0-128 128v128a213.333333 213.333333 0 0 0 213.333333 213.333334h256a213.333333 213.333333 0 0 0 213.333333-213.333334V213.333333a128 128 0 0 0-128-128h-170.666666V42.666667h-85.333334zM256 213.333333a42.666667 42.666667 0 0 1 42.666667-42.666666h426.666666a42.666667 42.666667 0 0 1 42.666667 42.666666v128a128 128 0 0 1-128 128H384a128 128 0 0 1-128-128V213.333333z m149.333333 170.666667a64 64 0 1 0 0-128 64 64 0 0 0 0 128z m213.333334 0a64 64 0 1 0 0-128 64 64 0 0 0 0 128zM256 938.666667a256 256 0 0 1 512 0h85.333333a341.333333 341.333333 0 1 0-682.666666 0h85.333333z" fill="currentColor"/>
        </svg>
      </button>
    </nav>

    <div class="sidebar-bottom">
      <button
        v-if="tipVisible && tipText"
        class="nav-item update-tip"
        :class="`update-tip--${status}`"
        type="button"
        :title="`${tipText} · ${tipTitle}`"
        :aria-label="`${tipText} · ${tipTitle}`"
        :aria-disabled="updateInProgress"
        @click="handleTipClick"
      >
        <span
          class="update-tip-icon-wrap"
          :class="{ 'is-progress': updateInProgress }"
          aria-hidden="true"
        >
          <svg
            v-if="updateInProgress"
            class="update-tip-ring"
            viewBox="0 0 36 36"
          >
            <circle class="update-tip-ring-bg" cx="18" cy="18" r="15.5" />
            <circle
              class="update-tip-ring-fg"
              cx="18"
              cy="18"
              r="15.5"
              :style="ringStyle"
            />
          </svg>
          <svg
            class="update-tip-icon"
            viewBox="0 0 1024 1024"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path d="M307.173388 679.532423c0 28.903692-22.882089 52.26751-51.183621 52.267509h-51.123405C101.174367 731.920364 13.800914 652.796507 1.456629 547.599112-10.82744 442.401716 55.771484 344.49046 156.57311 319.561025 177.046558 156.255165 301.69373 27.031576 461.266196 3.727974c159.452034-23.243386 314.568515 65.213955 378.939445 216.17553 121.997667 36.731775 199.074179 159.452034 180.828723 288.073463-18.245456 128.621429-126.212788 224.003613-253.449249 223.822965a51.725565 51.725565 0 0 1-51.123405-52.267509c0-28.903692 22.882089-52.26751 51.183621-52.26751 76.35392 0.180648 141.266795-57.024576 152.226111-134.281736 10.959317-77.196944-35.346807-150.901359-108.569493-172.880208l-45.764179-13.849685-19.08848-44.559859c-45.884611-107.846901-156.682097-171.073727-270.671032-154.51432-113.928719 16.619623-203.048436 108.930789-217.68093 225.56923L249.305788 404.224756l-68.525836 16.920703c-49.979301 12.826013-82.917466 61.600994-76.835648 113.92872 6.142035 52.387942 49.37714 91.829438 100.982274 92.190734h51.183621c28.241316 0 51.183621 23.424034 51.183621 52.26751z m385.743856 107.003876a53.050318 53.050318 0 0 1 0 73.885063l-145.000188 148.010989a50.461029 50.461029 0 0 1-72.379662 0L330.597422 860.421362a53.050318 53.050318 0 0 1 0.60216-73.222687 50.400813 50.400813 0 0 1 71.777502-0.662376l57.747168 59.011704V418.25509c0-28.903692 22.882089-52.26751 51.183621-52.26751 28.241316 0 51.123405 23.363818 51.123405 52.26751v427.112265l57.626736-58.831056a50.400813 50.400813 0 0 1 72.25923 0z" fill="currentColor"/>
          </svg>
        </span>
      </button>
      <button
        class="nav-item"
        @click="$emit('navigate', 'settings')"
        type="button"
        :aria-current="activeTab === 'settings' ? 'page' : undefined"
        aria-label="设置"
        title="设置"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="2"/>
          <path d="M19.4 15C19.2669 15.3016 19.2272 15.6362 19.286 15.9606C19.3448 16.285 19.4995 16.5843 19.73 16.82L19.79 16.88C19.976 17.0657 20.1235 17.2863 20.2241 17.5291C20.3248 17.7719 20.3766 18.0322 20.3766 18.295C20.3766 18.5578 20.3248 18.8181 20.2241 19.0609C20.1235 19.3037 19.976 19.5243 19.79 19.71C19.6043 19.896 19.3837 20.0435 19.1409 20.1441C18.8981 20.2448 18.6378 20.2966 18.375 20.2966C18.1122 20.2966 17.8519 20.2448 17.6091 20.1441C17.3663 20.0435 17.1457 19.896 16.96 19.71L16.9 19.65C16.6643 19.4195 16.365 19.2648 16.0406 19.206C15.7162 19.1472 15.3816 19.1869 15.08 19.32C14.7842 19.4468 14.532 19.6572 14.3543 19.9255C14.1766 20.1938 14.0813 20.5082 14.08 20.83V21C14.08 21.5304 13.8693 22.0391 13.4942 22.4142C13.1191 22.7893 12.6104 23 12.08 23C11.5496 23 11.0409 22.7893 10.6658 22.4142C10.2907 22.0391 10.08 21.5304 10.08 21V20.91C10.0723 20.579 9.96512 20.2573 9.77251 19.9887C9.5799 19.7201 9.31074 19.5176 9 19.41C8.69838 19.2769 8.36381 19.2372 8.03941 19.296C7.71502 19.3548 7.41568 19.5095 7.18 19.74L7.12 19.8C6.93425 19.986 6.71368 20.1335 6.47088 20.2341C6.22808 20.3348 5.96783 20.3866 5.705 20.3866C5.44217 20.3866 5.18192 20.3348 4.93912 20.2341C4.69632 20.1335 4.47575 19.986 4.29 19.8C4.10405 19.6143 3.95653 19.3937 3.85588 19.1509C3.75523 18.9081 3.70343 18.6478 3.70343 18.385C3.70343 18.1222 3.75523 17.8619 3.85588 17.6191C3.95653 17.3763 4.10405 17.1557 4.29 16.97L4.35 16.91C4.58054 16.6743 4.73519 16.375 4.794 16.0506C4.85282 15.7262 4.81312 15.3916 4.68 15.09C4.55324 14.7942 4.34276 14.542 4.07447 14.3643C3.80618 14.1866 3.49179 14.0913 3.17 14.09H3C2.46957 14.09 1.96086 13.8793 1.58579 13.5042C1.21071 13.1291 1 12.6204 1 12.09C1 11.5596 1.21071 11.0509 1.58579 10.6758C1.96086 10.3007 2.46957 10.09 3 10.09H3.09C3.42099 10.0823 3.742 9.97512 4.01062 9.78251C4.27925 9.5899 4.48167 9.32074 4.59 9.01C4.72312 8.70838 4.76282 8.37381 4.704 8.04941C4.64519 7.72502 4.49054 7.42568 4.26 7.19L4.2 7.13C4.01405 6.94425 3.86653 6.72368 3.76588 6.48088C3.66523 6.23808 3.61343 5.97783 3.61343 5.715C3.61343 5.45217 3.66523 5.19192 3.76588 4.94912C3.86653 4.70632 4.01405 4.48575 4.2 4.3C4.38575 4.11405 4.60632 3.96653 4.84912 3.86588C5.09192 3.76523 5.35217 3.71343 5.615 3.71343C5.87783 3.71343 6.13808 3.76523 6.38088 3.86588C6.62368 3.96653 6.84425 4.11405 7.03 4.3L7.09 4.36C7.32568 4.59054 7.62502 4.74519 7.94941 4.804C8.27381 4.86282 8.60838 4.82312 8.91 4.69H9C9.29577 4.56324 9.54802 4.35276 9.72569 4.08447C9.90337 3.81618 9.99872 3.50179 10 3.18V3C10 2.46957 10.2107 1.96086 10.5858 1.58579C10.9609 1.21071 11.4696 1 12 1C12.5304 1 13.0391 1.21071 13.4142 1.58579C13.7893 1.96086 14 2.46957 14 3V3.09C14.0013 3.41179 14.0966 3.72618 14.2743 3.99447C14.452 4.26276 14.7042 4.47324 15 4.6C15.3016 4.73312 15.6362 4.77282 15.9606 4.714C16.285 4.65519 16.5843 4.50054 16.82 4.27L16.88 4.21C17.0657 4.02405 17.2863 3.87653 17.5291 3.77588C17.7719 3.67523 18.0322 3.62343 18.295 3.62343C18.5578 3.62343 18.8181 3.67523 19.0609 3.77588C19.3037 3.87653 19.5243 4.02405 19.71 4.21C19.896 4.39575 20.0435 4.61632 20.1441 4.85912C20.2448 5.10192 20.2966 5.36217 20.2966 5.625C20.2966 5.88783 20.2448 6.14808 20.1441 6.39088C20.0435 6.63368 19.896 6.85425 19.71 7.04L19.65 7.1C19.4195 7.33568 19.2648 7.63502 19.206 7.95941C19.1472 8.28381 19.1869 8.61838 19.32 8.92V9C19.4468 9.29577 19.6572 9.54802 19.9255 9.72569C20.1938 9.90337 20.5082 9.99872 20.83 10H21C21.5304 10 22.0391 10.2107 22.4142 10.5858C22.7893 10.9609 23 11.4696 23 12C23 12.5304 22.7893 13.0391 22.4142 13.4142C22.0391 13.7893 21.5304 14 21 14H20.91C20.5882 14.0013 20.2738 14.0966 20.0055 14.2743C19.7372 14.452 19.5268 14.7042 19.4 15Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
      <SidebarUserEntry :active="activeTab === 'profile'" @navigate="$emit('navigate', $event)" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useAppUpdate } from '../composables/useAppUpdate'
import SidebarUserEntry from './sidebar/SidebarUserEntry.vue'
import { serverRunning } from '../services/app/serverState'

interface Props {
  activeTab: string
}

defineProps<Props>()
defineEmits<{
  navigate: [tab: string]
}>()

const {
  tipVisible,
  tipText,
  tipTitle,
  status,
  progress,
  handleTipClick,
} = useAppUpdate()

const updateInProgress = computed(() => status.value === 'downloading' || status.value === 'installing')

const RING_C = 2 * Math.PI * 15.5
const ringStyle = computed(() => {
  const pct = Math.min(100, Math.max(status.value === 'installing' ? 100 : progress.value, 4))
  const offset = RING_C * (1 - pct / 100)
  return {
    strokeDasharray: `${RING_C}`,
    strokeDashoffset: `${offset}`,
  }
})
</script>

<style scoped>
.sidebar {
  position: relative;
  z-index: 20;
  width: 54px;
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
}

.sidebar-header {
  padding: 20px 0;
  border-bottom: 1px solid var(--border-primary);
  display: flex;
  align-items: center;
  justify-content: center;
}

.app-logo {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  background: rgba(255, 255, 255, 0.1);
  border-radius: 8px;
}

.sidebar-nav {
  padding: 0px;
  flex: 1;
  align-items: center;
  justify-items: center;
}

.sidebar-bottom {
  padding: 4px 0;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.nav-item {
  border-radius: 12px;
  width: fit-content;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  cursor: pointer;
  position: relative;
  margin: 4px;
  color: var(--nav-item-text);
  background: transparent;
  border: 1px solid transparent;
}

.nav-item:focus-visible {
  outline: 2px solid var(--border-focus);
  outline-offset: -2px;
}

.nav-item:not(.update-tip) {
  isolation: isolate;
}

.nav-item:not(.update-tip)::before {
  content: '';
  position: absolute;
  inset: 4px 3px;
  z-index: -1;
  border-radius: 10px;
  pointer-events: none;
}

.nav-item:not([aria-current="page"], .update-tip):focus-visible {
  color: var(--nav-item-text-hover);
}

.nav-item:not([aria-current="page"], .update-tip):focus-visible::before {
  background-color: var(--nav-item-bg-hover);
}

.nav-item[aria-current="page"] {
  color: var(--nav-item-text-active);
}

.nav-item[aria-current="page"]::before {
  background-color: var(--nav-item-bg-active);
}

@media (hover: hover) and (pointer: fine) {
  .nav-item:not([aria-current="page"], .update-tip):hover {
    color: var(--nav-item-text-hover);
  }

  .nav-item:not([aria-current="page"], .update-tip):hover::before {
    background-color: var(--nav-item-bg-hover);
  }

  .nav-item.update-tip:not([aria-disabled="true"]):hover {
    background-color: #ea580c;
  }
}

@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
  .nav-item:not([aria-current="page"], .update-tip, :focus-visible)::before,
  .nav-item.update-tip:not([aria-disabled="true"], :focus-visible) {
    transition: background-color 120ms ease-out;
  }
}

.nav-item svg {
  flex-shrink: 0;
}

.nav-item.update-tip {
  border-radius: 100%;
  padding: 7px;
  color: #fff;
  background: #f97316;
  border-color: transparent;
}

.update-tip[aria-disabled="true"] {
  cursor: default;
}

.update-tip-icon-wrap {
  position: relative;
  width: 22px;
  height: 22px;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: inherit;
}

.update-tip-icon {
  width: 16px;
  height: 16px;
  display: block;
  position: relative;
  z-index: 1;
}

.update-tip-icon-wrap.is-progress .update-tip-icon {
  width: 12px;
  height: 12px;
}

.update-tip-ring {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}

.update-tip-ring-bg,
.update-tip-ring-fg {
  fill: none;
  stroke-width: 2.5;
}

.update-tip-ring-bg {
  stroke: rgb(255 255 255 / 28%);
}

.update-tip-ring-fg {
  stroke: currentColor;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.2s ease;
}

.fly-icon {
  transform-origin: center;
  animation: fly-idle 3s ease-in-out infinite;
}

@keyframes fly-idle {
  0%, 100% { transform: translate(0, 0) rotate(0deg); }
  30%       { transform: translate(1px, -2px) rotate(-3deg); }
  60%       { transform: translate(-1px, -3px) rotate(3deg); }
}
</style>

import { createRouter, createWebHistory } from 'vue-router'
import HomeView from './views/HomeView.vue'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: HomeView },
    // Phones use `/` for the supplier list, so the overview gets its own address there.
    { path: '/overview', name: 'overview', component: HomeView },
    {
      path: '/suppliers/:id',
      name: 'supplier',
      component: () => import('./views/LedgerView.vue'),
      props: true,
    },
    {
      path: '/pending',
      name: 'pending',
      component: () => import('./views/PendingView.vue'),
    },
    {
      path: '/statistics',
      name: 'statistics',
      component: () => import('./views/StatsView.vue'),
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('./views/SettingsView.vue'),
    },
    { path: '/:path(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

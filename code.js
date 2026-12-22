const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36'
const SITE = 'https://e.show'
const TMDB_IMG = 'https://image.tmdb.org/t/p/w500'
const FILTER_KW = '155477|190370|159551|198385|10053'

const $config = {
    username: 'leiyanli198625@gmail.com',
    password: 'yu198625',
}

const appConfig = {
    ver: 1,
    title: 'e.show',
    site: SITE,
    tabs: [
        {
            name: '热门电影',
            ext: { path: '/discover/movie', query: 'sort_by=popularity.desc&vote_count.gte=20' },
        },
        {
            name: '热门剧集',
            ext: { path: '/discover/tv', query: 'sort_by=popularity.desc&vote_count.gte=10' },
        },
        {
            name: '国产剧',
            ext: { path: '/discover/tv', query: 'with_origin_country=CN|HK|TW&sort_by=popularity.desc' },
        },
        {
            name: '动漫',
            ext: { path: '/discover/tv', query: 'with_genres=16&sort_by=popularity.desc' },
        },
        {
            name: '纪录片',
            ext: { path: '/discover/tv', query: 'with_genres=99&with_origin_country=CN|HK|TW&sort_by=vote_average.desc&vote_count.gte=3' },
        },
    ],
}

// 自动登录并缓存 userToken
async function getToken(forceRefresh = false) {
    if (!forceRefresh) {
        const cached = $cache.get('eshow_user_token')
        if (cached) return cached
    }

    if (!$config || !$config.username || !$config.password) {
        $utils.toastError('请在脚本中填入账号和密码')
        return ''
    }

    const res = await $fetch.post(
        `${SITE}/api/auth/v2board`,
        JSON.stringify({
            email: $config.username,
            password: $config.password,
        }),
        {
            headers: {
                'User-Agent': UA,
                'Content-Type': 'application/json',
            },
        }
    )

    const data = typeof res.data === 'string' ? argsify(res.data) : res.data
    if (data && data.success && data.userToken) {
        $cache.set('eshow_user_token', data.userToken)
        return data.userToken
    }

    $utils.toastError(data?.message || 'e.show 登录失败')
    return ''
}

// 解析 SSE 流式返回数据
function parseSSE(rawText) {
    const items = []
    const lines = String(rawText || '').split('\n')
    for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const jsonStr = line.slice(5).trim()
        if (!jsonStr || jsonStr === '{}') continue
        try {
            const arr = JSON.parse(jsonStr)
            if (Array.isArray(arr)) items.push(...arr)
        } catch (e) {}
    }
    return items
}

// 调用聚合搜索接口（支持 Token 过期自动重试）
async function queryAggregateSearch(keyword, original = '') {
    let token = await getToken()
    if (!token) return []

    const buildUrl = (tk) => {
        let u = `${SITE}/api/search?wd=${encodeURIComponent(keyword)}&stream=true&fix=1&token=${encodeURIComponent(tk)}`
        if (original && original !== keyword) {
            u += `&original=${encodeURIComponent(original)}`
        }
        return u
    }

    let res = await $fetch.get(buildUrl(token), {
        headers: { 'User-Agent': UA, 'Accept': 'text/event-stream' },
    })

    let rawItems = parseSSE(res.data)
    if (rawItems.length === 0) {
        token = await getToken(true)
        if (token) {
            res = await $fetch.get(buildUrl(token), {
                headers: { 'User-Agent': UA, 'Accept': 'text/event-stream' },
            })
            rawItems = parseSSE(res.data)
        }
    }
    return rawItems.filter((item) => item.vod_play_url && item.vod_play_url.includes('.m3u8'))
}

// 提取 m3u8 播放线路与剧集
function extractGroupsFromItem(item) {
    const fromList = String(item.vod_play_from || '').split('$$$')
    const urlGroups = String(item.vod_play_url || '').split('$$$')
    const siteName = item.site_name || '默认'
    const groups = []

    urlGroups.forEach((groupStr, idx) => {
        const tracks = []
        for (const ep of groupStr.split('#')) {
            if (!ep || !ep.includes('$')) continue
            const [name, url] = ep.split('$')
            if (url && url.includes('.m3u8')) {
                tracks.push({ name: name.trim(), ext: { url: url.trim() } })
            }
        }
        if (tracks.length > 0) {
            const lineTag = fromList[idx] ? `${siteName}-${fromList[idx]}` : `${siteName}-线路${idx + 1}`
            const title = item.vod_name ? `${lineTag} (${item.vod_name})` : lineTag
            groups.push({ title, tracks })
        }
    })
    return groups
}

// ==================== XPTV 核心函数 ====================

async function getConfig() {
    return jsonify(appConfig)
}

async function getCards(ext) {
    ext = argsify(ext)
    const page = ext.page || 1
    const url = `${SITE}/api/tmdb-proxy?path=${encodeURIComponent(ext.path)}&${ext.query}&include_adult=false&without_keywords=${encodeURIComponent(FILTER_KW)}&page=${page}`

    const res = await $fetch.get(url, { headers: { 'User-Agent': UA } })
    const data = typeof res.data === 'string' ? argsify(res.data) : res.data
    const cards = []

    for (const item of data?.results || []) {
        const name = item.name || item.title || ''
        if (!name) continue
        const score = item.vote_average ? `${Number(item.vote_average).toFixed(1)}分` : ''
        const year = (item.first_air_date || item.release_date || '').slice(0, 4)

        cards.push({
            vod_id: `tmdb_${item.id}`,
            vod_name: name,
            vod_pic: item.poster_path ? `${TMDB_IMG}${item.poster_path}` : '',
            vod_remarks: [score, year].filter(Boolean).join(' · '),
            ext: {
                from: 'tmdb',
                wd: name,
                original: item.original_name || item.original_title || '',
            },
        })
    }

    return jsonify({ list: cards })
}

async function search(ext) {
    ext = argsify(ext)
    const keyword = ext.text || ext.wd || ''
    if (!keyword) return jsonify({ list: [] })

    const rawItems = await queryAggregateSearch(keyword)
    const cards = rawItems.map((item) => ({
        vod_id: `${item.site_key || 'site'}_${item.vod_id}`,
        vod_name: item.vod_name || '未知片名',
        vod_pic: item.vod_pic || '',
        vod_remarks: `${item.site_name ? `[${item.site_name}] ` : ''}${item.vod_remarks || ''}`.trim(),
        ext: {
            from: 'search',
            playFrom: item.vod_play_from || '',
            playUrl: item.vod_play_url || '',
            siteName: item.site_name || '默认',
            vodName: item.vod_name || '',
        },
    }))

    return jsonify({ list: cards })
}

async function getTracks(ext) {
    ext = argsify(ext)

    if (ext.from === 'search' && ext.playUrl) {
        const groups = extractGroupsFromItem({
            vod_play_from: ext.playFrom,
            vod_play_url: ext.playUrl,
            site_name: ext.siteName,
            vod_name: '',
        })
        return jsonify({ list: groups })
    }

    const rawItems = await queryAggregateSearch(ext.wd, ext.original)
    const groups = []
    for (const item of rawItems) {
        groups.push(...extractGroupsFromItem(item))
    }
    return jsonify({ list: groups })
}

async function getPlayinfo(ext) {
    ext = argsify(ext)
    return jsonify({
        urls: ext.url ? [ext.url] : [],
        headers: [{ 'User-Agent': UA }],
    })
}

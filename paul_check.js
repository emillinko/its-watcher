
const { chromium } = require("playwright");
const fs = require("fs");

const URL =
  "https://www.tablecheck.com/ja/shops/paul-yotsuya/reserve";

const HISTORY_FILE = "paul_notified.json";
const TARGET_TIMES = ["08:00", "08:30"];

let manualCheckStarted = false;

// =====================================
// 日付関係
// =====================================

function formatDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");

  return y + "-" + m + "-" + d;
}

function addDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

// 日本時間の日付を取得
function getTokyoDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const values = {};

  for (const part of parts) {
    values[part.type] = part.value;
  }

  return new Date(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day)
  );
}

// 今日以降で最初の日曜日を取得
function getFirstSunday(date) {
  const result = new Date(date);
  const daysUntilSunday = (7 - result.getDay()) % 7;

  result.setDate(result.getDate() + daysUntilSunday);

  return result;
}

function getTimeText(epoch) {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(Number(epoch) * 1000);
}

function formatSlot(slot) {
  const date = new Date(slot.epoch * 1000);

  const dateText = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short"
  }).format(date);

  const timeText = getTimeText(slot.epoch);

  return dateText + " " + timeText;
}

// =====================================
// 通知履歴
// =====================================

function loadHistory() {
  if (!fs.existsSync(HISTORY_FILE)) {
    return [];
  }

  const saved = JSON.parse(
    fs.readFileSync(HISTORY_FILE, "utf8")
  );

  if (!Array.isArray(saved.slots)) {
    throw new Error(
      "通知履歴の形式が正しくありません"
    );
  }

  return saved.slots;
}

function saveHistory(keys) {
  const data = {
    updated_at: new Date().toISOString(),
    slots: keys
  };

  fs.writeFileSync(
    HISTORY_FILE,
    JSON.stringify(data, null, 2) + "\n",
    "utf8"
  );
}

// =====================================
// Discord通知
// =====================================

async function sendDiscord(slots) {
  const privateWebhook =
    process.env.DISCORD_WEBHOOK_URL_PRIVATE;

  if (!privateWebhook) {
    throw new Error(
      "DISCORD_WEBHOOK_URL_PRIVATE が設定されていません"
    );
  }

  const reservationUrl =
    "https://www.tablecheck.com/ja/shops/paul-yotsuya/reserve";

  const lines = [
    "🟢 **PAUL四谷 モーニングビュッフェに新しい空席！**",
    "大人2名",
    ""
  ];

  for (const slot of slots) {
    lines.push("・" + formatSlot(slot));
  }

  lines.push("");
  lines.push(
    "🔗 **[予約ページを開く](" +
    reservationUrl +
    ")**"
  );

  lines.push(reservationUrl);

  const response = await fetch(privateWebhook, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      content: lines.join("\n")
    })
  });

  if (!response.ok) {
    const body = await response.text();

    throw new Error(
      "Discord通知エラー: HTTP " +
      response.status +
      " " +
      body
    );
  }

  console.log("Discord通知成功！");
}

// =====================================
// TableCheck API取得
// =====================================

async function fetchAvailability(
  page,
  info,
  requestDate
) {
  console.log("取得中: " + requestDate);

  const order =
    info.requestData.reservation.orders_attributes[0];

  const result = await page.evaluate(async (params) => {
    const query = new URLSearchParams();

    query.append(
      "authenticity_token",
      params.token
    );

    query.append(
      "reservation[num_people_adult]",
      params.adult
    );

    query.append(
      "reservation[num_people_baby]",
      params.baby
    );

    query.append(
      "reservation[orders_attributes][0][menu_item_id]",
      params.menuId
    );

    query.append(
      "reservation[orders_attributes][0][is_group_order]",
      params.groupOrder
    );

    query.append(
      "reservation[start_date]",
      params.startDate
    );

    const apiUrl =
      "/ja/shops/paul-yotsuya/available/timetable?" +
      query.toString();

    const response = await fetch(apiUrl, {
      credentials: "same-origin"
    });

    let data = {};

    try {
      data = await response.json();
    } catch (error) {
      data = {};
    }

    return {
      status: response.status,
      data: data
    };
  }, {
    token: info.token,
    adult:
      info.requestData.reservation.num_people_adult,
    baby:
      info.requestData.reservation.num_people_baby || "",
    menuId: order.menu_item_id,
    groupOrder: order.is_group_order,
    startDate: requestDate
  });

  if (result.status !== 200) {
    throw new Error(
      "APIエラー: " +
      requestDate +
      " HTTP " +
      result.status
    );
  }

  if (
    !result.data ||
    !result.data.data ||
    !result.data.data.slots
  ) {
    throw new Error(
      "空席データを取得できません: " + requestDate
    );
  }

  return result.data.data.slots;
}

// =====================================
// メイン処理
// =====================================

(async () => {
  let browser = null;

  try {
    console.log("PAULスクリプト開始");
    console.log("ブラウザ起動開始");

    browser = await chromium.launch({
      headless: true
    });

    console.log("ブラウザ起動成功");

    const page = await browser.newPage({
      locale: "ja-JP",
      timezoneId: "Asia/Tokyo"
    });

    // =================================
    // 通信ログ
    // =================================

    page.on("request", (request) => {
      if (
        !request.url().includes("/available/timetable")
      ) {
        return;
      }

      console.log("");
      console.log(
        "===== TableCheck通信リクエスト ====="
      );

      console.log(
        "区分: " +
        (manualCheckStarted
          ? "スクリプト取得"
          : "画面側")
      );

      const rawUrl = request.url();
      const queryString = rawUrl.split("?")[1] || "";

      const params = new URLSearchParams(queryString);

      // 認証トークンはログに出さない
      params.delete("authenticity_token");

      console.log("条件:", params.toString());
    });

    page.on("response", async (response) => {
      if (
        !response.url().includes("/available/timetable")
      ) {
        return;
      }

      console.log("");
      console.log(
        "===== TableCheck通信レスポンス ====="
      );

      console.log(
        "区分: " +
        (manualCheckStarted
          ? "スクリプト取得"
          : "画面側")
      );

      console.log("HTTP:", response.status());

      try {
        const body = await response.json();
        const slots = body?.data?.slots;

        if (!slots) {
          console.log("空席データなし");
          console.log(
            JSON.stringify(body).slice(0, 1500)
          );
          return;
        }

        for (const date of Object.keys(slots).sort()) {
          const breakfast = [];

          for (
            const [epoch, slot]
            of Object.entries(slots[date])
          ) {
            if (slot.meal !== "breakfast") {
              continue;
            }

            const time = getTimeText(epoch);

            breakfast.push(
              time +
              " / available: " +
              slot.available
            );
          }

          if (breakfast.length > 0) {
            console.log(
              date + " " + breakfast.join(" | ")
            );
          }
        }
      } catch (error) {
        console.log(
          "レスポンス解析失敗:",
          error.message
        );
      }
    });

    // =================================
    // TableCheck画面を開く
    // =================================

    console.log("TableCheckに接続します");

    await page.goto(URL, {
      waitUntil: "domcontentloaded",
      timeout: 30000
    });

    console.log("ページ読み込み成功");

    await page.waitForTimeout(4000);

    const agreement = page.getByText(
      "「お店からのお知らせ」を読み、内容を理解して同意する",
      { exact: true }
    );

    if (await agreement.count() > 0) {
      console.log("お知らせの同意をクリックします");

      await agreement.first().click();

      await page.waitForTimeout(1000);
    }

    // =================================
    // 人数設定
    // =================================

    console.log("人数を2名に設定します");

    await page.locator(
      "#reservation_num_people_adult"
    ).selectOption("2");

    await page.waitForTimeout(1000);

    // =================================
    // モーニングビュッフェ選択
    // =================================

    console.log("モーニングビュッフェを選択します");

    await page.locator(
      "#reservation_orders_attributes_1_is_group_order"
    ).check({ force: true });

    await page.waitForTimeout(2000);

    // =================================
    // 予約情報取得
    // =================================

    console.log("予約情報を取得します");

    const info = await page.evaluate(() => {
      const data = Reserve.sanitizedFormData();

      return {
        token: data.authenticity_token,
        requestData: OnlineAvailability.requestData()
      };
    });

    const order =
      info.requestData.reservation.orders_attributes[0];

    if (!order || !order.menu_item_id) {
      throw new Error(
        "モーニングビュッフェのメニュー情報を取得できません"
      );
    }

    // =================================
    // 対象期間
    // =================================

    const today = getTokyoDate();

    const endDate = new Date(
      today.getFullYear(),
      today.getMonth() + 2,
      0
    );

    const todayText = formatDate(today);
    const endText = formatDate(endDate);

    console.log("");
    console.log("====================================");
    console.log(
      "PAUL四谷 モーニングビュッフェ空席チェック"
    );
    console.log(
      "対象期間: " + todayText + " ～ " + endText
    );
    console.log("人数: 大人2名");
    console.log("対象: 土日・朝食 08:00 / 08:30");
    console.log("====================================");

    // =================================
    // 毎週日曜日を基準に取得
    // =================================

    const requestDates = [];

    let sunday = getFirstSunday(today);

    // 最終土曜日も取得できるよう、
    // 対象期限の翌日曜日まで確認する
    const lastSunday = addDays(endDate, 1);

    while (sunday <= lastSunday) {
      requestDates.push(formatDate(sunday));
      sunday = addDays(sunday, 7);
    }

    console.log("");
    console.log("週ごとの空席情報を取得します");
    console.log("日曜日基準で確認します");
    console.log("取得回数: " + requestDates.length);
    console.log("");

    const allSlots = {};
    const confirmedDates = new Set();

    manualCheckStarted = true;

    for (const requestDate of requestDates) {
      // 日曜日を指定して土日を取得
      let slots = await fetchAvailability(
        page,
        info,
        requestDate
      );

      let returnedDates = Object.keys(slots);

      console.log(
        "  取得した日付一覧: " +
        returnedDates.join(", ")
      );

      // データが空なら翌日の月曜日でも再確認
      if (returnedDates.length === 0) {
        const retryDate = formatDate(
          addDays(
            new Date(
              Number(requestDate.slice(0, 4)),
              Number(requestDate.slice(5, 7)) - 1,
              Number(requestDate.slice(8, 10))
            ),
            1
          )
        );

        console.log(
          "  データが空のため翌日でも再確認: " +
          retryDate
        );

        const retrySlots = await fetchAvailability(
          page,
          info,
          retryDate
        );

        const retryDates = Object.keys(retrySlots);

        console.log(
          "  再確認で取得した日付一覧: " +
          retryDates.join(", ")
        );

        slots = {
          ...slots,
          ...retrySlots
        };

        returnedDates = Object.keys(slots);
      }

      console.log(
        "  最終取得日付数: " + returnedDates.length
      );

      if (returnedDates.length === 0) {
        console.log(
          "  この週は日付データを確認できませんでした"
        );
      }

      // =================================
      // 空席データを集約
      // =================================

      for (const date of returnedDates) {
        if (date < todayText || date > endText) {
          continue;
        }

        const dateParts = date.split("-");

        const dateObject = new Date(
          Number(dateParts[0]),
          Number(dateParts[1]) - 1,
          Number(dateParts[2])
        );

        const day = dateObject.getDay();

        // 土日以外は対象外
        if (day !== 0 && day !== 6) {
          continue;
        }

        // APIから日付が返ったことを記録
        confirmedDates.add(date);

        const daySlots = slots[date] || {};

        for (const epoch in daySlots) {
          const slot = daySlots[epoch];

          if (slot.meal !== "breakfast") {
            continue;
          }

          const time = getTimeText(epoch);

          if (!TARGET_TIMES.includes(time)) {
            continue;
          }

          const key = date + "_" + epoch;

          allSlots[key] = {
            key: key,
            date: date,
            epoch: Number(epoch),
            available: slot.available === true
          };
        }
      }
    }

    // =================================
    // 空席結果
    // =================================

    console.log("");
    console.log("========== 空席結果 ==========");

    const results = Object.values(allSlots);

    results.sort((a, b) => {
      return a.epoch - b.epoch;
    });

    const availableSlots = results.filter((slot) => {
      return slot.available;
    });

    for (const slot of results) {
      console.log(
        formatSlot(slot) +
        " / available: " +
        slot.available
      );
    }

    if (results.length === 0) {
      console.log(
        "対象時間の空席データを取得できませんでした"
      );
    }

    console.log("");
    console.log(
      "確認できた土日の日付数: " +
      confirmedDates.size
    );
    console.log(
      "取得した対象時間枠数: " +
      results.length
    );
    console.log(
      "現在の空席数: " +
      availableSlots.length
    );

    // =================================
    // 通知履歴との比較
    // =================================

    console.log("通知履歴を読み込みます");

    const previousKeys = loadHistory();
    const previousSet = new Set(previousKeys);

    const currentKeys = availableSlots.map((slot) => {
      return slot.key;
    });

    const newSlots = availableSlots.filter((slot) => {
      return !previousSet.has(slot.key);
    });

    console.log(
      "通知済みデータ: " +
      previousKeys.length +
      "件"
    );

    console.log(
      "新しく出た空席数: " +
      newSlots.length
    );

    // =================================
    // Discord通知
    // =================================

    if (newSlots.length > 0) {
      console.log(
        "新しい空席をDiscordに通知します"
      );

      await sendDiscord(newSlots);
    } else {
      console.log("新しい空席はありません");
    }

    // =================================
    // 履歴更新
    // =================================

    // APIから日付データが返らなかった週の履歴は残す
    const preservedKeys = previousKeys.filter((key) => {
      const date = key.slice(0, 10);

      return !confirmedDates.has(date);
    });

    // 確認できた日付の現在の空席と、
    // 未確認日付の既存履歴を合わせる
    const nextHistory = [
      ...new Set([
        ...preservedKeys,
        ...currentKeys
      ])
    ];

    saveHistory(nextHistory);

    console.log(
      "通知履歴を保存しました: " +
      nextHistory.length +
      "件"
    );

    console.log("====================================");
    console.log("チェック終了");

  } catch (error) {
    console.error("");
    console.error("========== エラー ==========");
    console.error(error);
    console.error("============================");

    process.exitCode = 1;

  } finally {
    if (browser) {
      console.log("ブラウザを終了します");
      await browser.close();
    }
  }
})();

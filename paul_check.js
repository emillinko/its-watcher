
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

  return dateText + " " + getTimeText(slot.epoch);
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
// 指定した1日分のAPI取得
// =====================================

async function fetchAvailability(
  page,
  info,
  order,
  requestDate
) {
  console.log("");
  console.log("取得日: " + requestDate);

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

    const responseText = await response.text();

    let body;

    try {
      body = JSON.parse(responseText);
    } catch (error) {
      body = null;
    }

    return {
      status: response.status,
      body: body,
      responseText: responseText.slice(0, 1000)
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

  console.log("HTTP:", result.status);

  if (result.status !== 200) {
    throw new Error(
      "APIエラー: " +
      requestDate +
      " HTTP " +
      result.status
    );
  }

  const slots = result.body?.data?.slots;

  if (
    !slots ||
    typeof slots !== "object" ||
    Array.isArray(slots)
  ) {
    throw new Error(
      "空席データの形式が不正です: " +
      requestDate +
      " / " +
      result.responseText
    );
  }

  const returnedDates = Object.keys(slots).sort();

  console.log(
    "API返却日: " +
    (result.body.queried_date || "不明")
  );

  console.log(
    "返却された日付: " +
    (returnedDates.join(", ") || "なし")
  );

  return slots;
}

// =====================================
// モーニングビュッフェ選択
// =====================================

async function selectMorningBuffet(page) {
  const checkboxId =
    "reservation_orders_attributes_1_is_group_order";

  const checkbox = page.locator("#" + checkboxId);

  await checkbox.waitFor({
    state: "attached",
    timeout: 15000
  });

  console.log(
    "チェックボックス数:",
    await checkbox.count()
  );

  console.log(
    "チェックボックス表示状態:",
    await checkbox.isVisible()
  );

  let checked = await checkbox.isChecked();

  console.log(
    "選択前のチェック状態:",
    checked
  );

  if (!checked) {
    const label = page.locator(
      'label[for="' + checkboxId + '"]'
    );

    if (
      await label.count() > 0 &&
      await label.first().isVisible()
    ) {
      console.log("表示されているラベルをクリックします");
      await label.first().click();
    } else {
      console.log(
        "ラベルが見つからないためチェックボックスを直接操作します"
      );

      await checkbox.evaluate((element) => {
        element.click();
      });
    }
  }

  await page.waitForTimeout(1000);

  checked = await checkbox.isChecked();

  console.log(
    "選択後のチェック状態:",
    checked
  );

  if (!checked) {
    throw new Error(
      "モーニングビュッフェのチェックが入りませんでした"
    );
  }

  console.log("モーニングビュッフェ選択成功");
}

// =====================================
// 注文フォーム・API診断
// =====================================

async function diagnoseOrderForm(page) {
  console.log("");
  console.log("===== 注文フォームHTML診断 =====");

  const formInfo = await page.evaluate(() => {
    const inputs = Array.from(
      document.querySelectorAll(
        'input[name^="reservation[orders_attributes]"]'
      )
    );

    return inputs.map(input => ({
      name: input.name,
      value: input.value,
      type: input.type,
      checked: input.checked,
      disabled: input.disabled,
      visible: !!(
        input.offsetWidth ||
        input.offsetHeight ||
        input.getClientRects().length
      ),
      parentHTML:
        input.parentElement?.outerHTML?.slice(0, 1500)
    }));
  });

  console.log(JSON.stringify(formInfo, null, 2));

  console.log("");
  console.log("===== 注文情報API診断 =====");

  const apiInfo = await page.evaluate(() => {
    const reserveObj = window.Reserve;
    const availabilityObj = window.OnlineAvailability;

    let requestData = null;
    let requestDataError = null;

    try {
      requestData = availabilityObj?.requestData?.() ?? null;
    } catch (error) {
      requestDataError = String(error);
    }

    return {
      reserveExists: typeof reserveObj,
      sanitizedFormData:
        typeof reserveObj?.sanitizedFormData,
      onlineAvailability: typeof availabilityObj,
      requestData: requestData,
      requestDataError: requestDataError
    };
  });

  console.log(JSON.stringify(apiInfo, null, 2));

  console.log("===== 診断終了 =====");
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
    // 通信リクエストの確認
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

      params.delete("authenticity_token");

      console.log("条件:", params.toString());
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

    await selectMorningBuffet(page);

    await page.waitForTimeout(2000);

    // =================================
    // 注文フォーム診断
    // =================================

    await diagnoseOrderForm(page);

    // =================================
    // 予約情報取得
    // =================================

    console.log("");
    console.log("予約情報を取得します");

    const info = await page.evaluate(() => {
      const data = Reserve.sanitizedFormData();

      return {
        token: data.authenticity_token,
        requestData: OnlineAvailability.requestData()
      };
    });

    const orders =
      info.requestData.reservation.orders_attributes;

    console.log("");
    console.log("===== 注文情報の診断 =====");

    console.log(
      JSON.stringify(
        orders.map((item, index) => ({
          index: index,
          menu_item_id: item.menu_item_id,
          is_group_order: item.is_group_order
        })),
        null,
        2
      )
    );

    console.log("========================");

    // メニューIDが存在する注文を探す
    const order = orders.find(
      item => item && item.menu_item_id
    );

    if (!order) {
      throw new Error(
        "注文情報にmenu_item_idがありません。上の診断結果を確認してください"
      );
    }

    console.log(
      "使用するメニューID:",
      order.menu_item_id
    );

    console.log(
      "グループ注文:",
      order.is_group_order
    );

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
    // 土日の日付を1日ずつ作成
    // =================================

    const targetDates = [];

    for (
      let date = new Date(today);
      date <= endDate;
      date = addDays(date, 1)
    ) {
      const day = date.getDay();

      if (day === 0 || day === 6) {
        targetDates.push(formatDate(date));
      }
    }

    const targetDateSet = new Set(targetDates);

    console.log("");
    console.log("日付ごとに空席情報を取得します");
    console.log("土日の日付数: " + targetDates.length);
    console.log(
      "確認する日付: " + targetDates.join(", ")
    );

    // =================================
    // 日付ごとにAPIを取得
    // =================================

    const allSlots = {};
    const confirmedDates = new Set();

    manualCheckStarted = true;

    for (const requestDate of targetDates) {
      const slots = await fetchAvailability(
        page,
        info,
        order,
        requestDate
      );

      const returnedDates = Object.keys(slots);

      let foundTargetDate = false;

      for (const date of returnedDates) {
        if (!targetDateSet.has(date)) {
          continue;
        }

        foundTargetDate = true;
        confirmedDates.add(date);

        const daySlots = slots[date] || {};

        for (const epoch in daySlots) {
          const slot = daySlots[epoch];

          if (!slot || slot.meal !== "breakfast") {
            continue;
          }

          const time = getTimeText(epoch);

          if (!TARGET_TIMES.includes(time)) {
            continue;
          }

          const key = date + "_" + epoch;
          const isAvailable = slot.available === true;

          if (!allSlots[key]) {
            allSlots[key] = {
              key: key,
              date: date,
              epoch: Number(epoch),
              available: isAvailable
            };
          } else {
            allSlots[key].available =
              allSlots[key].available || isAvailable;
          }
        }
      }

      if (!foundTargetDate) {
        console.log(
          "指定日 " +
          requestDate +
          " のデータは返却されませんでした"
        );
      }

      await page.waitForTimeout(300);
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

    const missingDates = targetDates.filter((date) => {
      return !confirmedDates.has(date);
    });

    console.log("");
    console.log(
      "確認できた土日の日付数: " +
      confirmedDates.size +
      " / " +
      targetDates.length
    );

    console.log(
      "データ未確認の日付: " +
      (missingDates.join(", ") || "なし")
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
    // 通知履歴保存
    // =================================

    const preservedKeys = previousKeys.filter((key) => {
      const date = key.slice(0, 10);

      return !confirmedDates.has(date);
    });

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

-- panel.applescript: LINE's file panels (the open and save sheets) through System Events.
--
-- Usage: osascript panel.applescript COMMAND [ARG ...]
-- Prints lines of tab-separated fields. It reports and acts; lib/panel.js decides.
-- Raw AX calls into the panel's remote view were too slow on 15 Nov 2026 (one look took more
-- than 20 s), while System Events could see and press the same sheet. Every command here runs
-- under a timeout, and lib/macos/panel.js kills osascript after its own timeout.
-- Nothing here moves a panel to another folder: when it did, the folder menu and the sidebar did
-- not work, and a call hung. A panel stays in the folder it opened in.
--
-- Commands (a closed panel answers "open 0" to every command):
--   state [rows]      "open 1", then frame, button, default, cancel, field, popup, folder, list;
--                     with "rows" also one "row NAME SELECTED" line per row (every row: slow
--                     in a long list)
--   where             the folder on show, read without a click: "popup VALUE X Y W H" per pop-up
--                     button (the sheet's own, else those in its groups), and "url FROM VALUE"
--                     for a file URL the first row or the sheet exposes
--   find NAME ...     where rows with these names are, reading as few rows as it can: "count N",
--                     then "at NAME I" (1-based) per name found, and "reads N" (rows read)
--   scan A B NAME ... the same for rows A thru B only, read in one go: a long list read in parts,
--                     when find could not place a name (a list sorted by kind, say)
--   selected          the selected rows' names only: "selected NAME" per row
--   row I NAME        row I (1-based) of the file list, if it is still NAME: scroll it into
--                     view; "row NAME X Y W H" and "view X Y W H" (the list's scroll area)
--   button WHICH      default or cancel: "button 1 NAME X Y W H ENABLED"
--   press WHICH       default or cancel: press it by AX
--   set-name VALUE    a save panel's name field: set it and read it back
--   describe          the sheet's top elements, a few levels deep, for whoever fixes this

on run argv
	if (count of argv) is 0 then error "usage: panel.applescript COMMAND [ARG ...]" number 1000
	set cmd to item 1 of argv
	set args to rest of argv
	with timeout of 8 seconds
		set sh to my findSheet()
		if sh is missing value then return "open" & tab & "0"
		if cmd is "state" then return my stateOf(sh, args)
		if cmd is "where" then return my whereOf(sh)
		if cmd is "find" then return my findRows(sh, args)
		if cmd is "scan" then return my scanRows(sh, args)
		if cmd is "selected" then return my selectedOf(sh)
		if cmd is "row" then return my rowAt(sh, (item 1 of args) as integer, item 2 of args)
		if cmd is "button" then return my buttonOf(sh, item 1 of args)
		if cmd is "press" then return my pressOf(sh, item 1 of args)
		if cmd is "set-name" then return my setName(sh, item 1 of args)
		if cmd is "describe" then return my describe(sh)
	end timeout
	error "unknown command: " & cmd number 1001
end run

-- ---- finding things

-- LINE's process, by bundle id (helpers may share the name).
on lineProcess()
	tell application "System Events"
		set ps to (every process whose bundle identifier is "jp.naver.line.mac")
		if (count of ps) is 0 then return missing value
		return item 1 of ps
	end tell
end lineProcess

-- The first sheet on any of LINE's windows.
on findSheet()
	set lp to my lineProcess()
	if lp is missing value then return missing value
	tell application "System Events"
		repeat with i from 1 to (count of windows of lp)
			try
				if (count of sheets of window i of lp) > 0 then return sheet 1 of window i of lp
			end try
		end repeat
	end tell
	return missing value
end findSheet

-- The file list: an outline in the inner split group (the outer one starts with the sidebar).
on fileList(sh)
	tell application "System Events"
		try
			set ol to outline 1 of scroll area 1 of splitter group 1 of splitter group 1 of sh
			if exists ol then return ol
		end try
		try
			repeat with sa in (scroll areas of splitter group 1 of splitter group 1 of sh)
				if (count of outlines of sa) > 0 then return outline 1 of (contents of sa)
			end repeat
		end try
	end tell
	return missing value
end fileList

-- The folder pop-up: the top-most pop-up button of the sheet.
on folderPopup(sh)
	set best to missing value
	set bestY to 1000000
	tell application "System Events"
		set cands to {}
		try
			set cands to pop up buttons of sh
		end try
		repeat with pb in cands
			try
				set y to item 2 of (position of pb)
				if y < bestY then
					set best to contents of pb
					set bestY to y
				end if
			end try
		end repeat
	end tell
	return best
end folderPopup

-- Pop-up buttons inside the sheet's groups (an expanded save panel keeps its folder pop-up in
-- one): at most two groups down and 40 elements looked at, never inside the file list or the
-- sidebar, so a big folder is never walked.
on popupsBelow(sh)
	set found to {}
	set queue to {{sh, 0}}
	set n to 0
	tell application "System Events"
		repeat while (count of queue) > 0 and n < 40
			set {x, d} to item 1 of queue
			set queue to rest of queue
			set kids to {}
			try
				set kids to UI elements of x
			end try
			repeat with k in kids
				set n to n + 1
				set r to ""
				try
					set r to role of k
				end try
				if r is "AXPopUpButton" then
					set end of found to contents of k
				else if d < 2 and r is in {"AXGroup", "AXToolbar", "AXLayoutArea", "AXTabGroup"} then
					set end of queue to {contents of k, d + 1}
				end if
			end repeat
		end repeat
	end tell
	return found
end popupsBelow

on buttonFor(sh, which)
	tell application "System Events"
		set attr to "AXDefaultButton"
		if which is "cancel" then set attr to "AXCancelButton"
		try
			set b to value of attribute attr of sh
			if b is not missing value then return b
		end try
		set titles to {"Open", "Save", "Choose", "開啟", "打開", "儲存", "保存", "選擇", "開く", "選択"}
		if which is "cancel" then set titles to {"Cancel", "取消", "キャンセル"}
		repeat with t in titles
			if exists button (contents of t) of sh then return button (contents of t) of sh
		end repeat
	end tell
	return missing value
end buttonFor

-- A row's name: the text in its first cell.
on rowName(r)
	tell application "System Events"
		try
			return value of text field 1 of UI element 1 of r
		end try
		try
			return value of static text 1 of UI element 1 of r
		end try
		try
			return name of UI element 1 of r
		end try
	end tell
	return ""
end rowName

-- The first element under e (not e itself) whose role is `wanted` and, when `ident` is not
-- empty, whose AXIdentifier is `ident`: breadth first, at most `depth` levels down and 150
-- elements looked at, so a big file list is never walked.
on findRole(e, wanted, ident, depth)
	set queue to {{e, 0}}
	set n to 0
	tell application "System Events"
		repeat while (count of queue) > 0 and n < 150
			set {x, d} to item 1 of queue
			set queue to rest of queue
			set n to n + 1
			if d > 0 then
				set r to ""
				try
					set r to role of x
				end try
				if r is wanted then
					if ident is "" then return x
					try
						if (value of attribute "AXIdentifier" of x) is ident then return x
					end try
				end if
			end if
			if d < depth then
				try
					repeat with k in (UI elements of x)
						set end of queue to {contents of k, d + 1}
					end repeat
				end try
			end if
		end repeat
	end tell
	return missing value
end findRole

-- ---- output

on clean(x)
	if x is missing value then return ""
	try
		set s to x as text
	on error
		return ""
	end try
	set saved to AppleScript's text item delimiters
	set AppleScript's text item delimiters to {tab, return, linefeed}
	set parts to text items of s
	set AppleScript's text item delimiters to " "
	set s to parts as text
	set AppleScript's text item delimiters to saved
	return s
end clean

on clip(s, n)
	if (length of s) > n then return (text 1 thru n of s) & "…"
	return s
end clip

on frameOf(e)
	tell application "System Events"
		set p to position of e
		set z to size of e
	end tell
	return ((item 1 of p) as integer as text) & tab & ((item 2 of p) as integer as text) & tab & ((item 1 of z) as integer as text) & tab & ((item 2 of z) as integer as text)
end frameOf

-- A file URL as text, or a file object as its POSIX path.
on pathText(v)
	try
		if class of v is text then return my clean(v)
	end try
	try
		return POSIX path of v
	end try
	return my clean(v)
end pathText

-- "url FROM VALUE" lines for the AXURL and AXDocument attributes e has (often none).
on urlsOf(e, src)
	set out to ""
	repeat with a in {"AXURL", "AXDocument"}
		try
			tell application "System Events" to set v to value of attribute (contents of a) of e
			if v is not missing value then set out to out & linefeed & "url" & tab & src & tab & my pathText(v)
		end try
	end repeat
	return out
end urlsOf

-- ---- commands

on stateOf(sh, args)
	set wantRows to false
	if (count of args) > 0 then set wantRows to ((item 1 of args) is "rows")
	set out to "open" & tab & "1"
	try
		set out to out & linefeed & "frame" & tab & my frameOf(sh)
	end try
	tell application "System Events"
		try
			repeat with b in (buttons of sh)
				set out to out & linefeed & "button" & tab & my clean(name of b)
			end repeat
		end try
		try
			set out to out & linefeed & "default" & tab & my clean(name of (value of attribute "AXDefaultButton" of sh))
		end try
		try
			set out to out & linefeed & "cancel" & tab & my clean(name of (value of attribute "AXCancelButton" of sh))
		end try
		try
			repeat with t in (text fields of sh)
				set ident to ""
				try
					set ident to value of attribute "AXIdentifier" of t
				end try
				set out to out & linefeed & "field" & tab & my clean(ident) & tab & my clean(value of t)
			end repeat
		end try
		try
			repeat with pb in (pop up buttons of sh)
				set out to out & linefeed & "popup" & tab & my clean(value of pb)
			end repeat
		end try
	end tell
	set pb to my folderPopup(sh)
	if pb is not missing value then
		try
			tell application "System Events" to set v to value of pb
			set out to out & linefeed & "folder" & tab & my clean(v)
		end try
	end if
	-- An open panel's default button says Open: it has no name field to look for, and the walk
	-- costs a System Events round trip per element.
	set openPanel to false
	repeat with t in {"Open", "Choose", "開啟", "打開", "選擇", "開く", "選択"}
		if out contains (linefeed & "default" & tab & (contents of t)) then set openPanel to true
	end repeat
	if not openPanel and out does not contain ("field" & tab & "saveAsNameTextField") then
		set nf to my findRole(sh, "AXTextField", "saveAsNameTextField", 2)
		if nf is not missing value then
			try
				tell application "System Events" to set out to out & linefeed & "field" & tab & "saveAsNameTextField" & tab & my clean(value of nf)
			end try
		end if
	end if
	set ol to my fileList(sh)
	if ol is missing value then
		set out to out & linefeed & "list" & tab & "0"
	else
		set out to out & linefeed & "list" & tab & "1"
		if wantRows then set out to out & my rowsOf(ol)
	end if
	return out
end stateOf

on rowsOf(ol)
	set names to missing value
	set sels to missing value
	tell application "System Events"
		try
			set names to value of text field 1 of UI element 1 of every row of ol
			set sels to selected of every row of ol
		end try
		if names is missing value or sels is missing value or (count of names) is not (count of sels) then
			set names to {}
			set sels to {}
			repeat with i from 1 to (count of rows of ol)
				set end of names to my rowName(row i of ol)
				set sl to false
				try
					set sl to selected of row i of ol
				end try
				set end of sels to sl
			end repeat
		end if
	end tell
	set out to ""
	repeat with i from 1 to (count of names)
		set sl to "0"
		try
			if (item i of sels) is true then set sl to "1"
		end try
		set out to out & linefeed & "row" & tab & my clean(item i of names) & tab & sl
	end repeat
	return out
end rowsOf

-- Where the panel is, without a click: an AX press or a click on the folder pop-up opens a
-- menu, and calls hung after one. Values and frames only.
on whereOf(sh)
	set out to "open" & tab & "1"
	set pbs to {}
	tell application "System Events"
		try
			set pbs to pop up buttons of sh
		end try
	end tell
	if (count of pbs) is 0 then set pbs to my popupsBelow(sh)
	repeat with pb in pbs
		try
			tell application "System Events" to set v to value of pb
			set out to out & linefeed & "popup" & tab & my clean(v) & tab & my frameOf(pb)
		end try
	end repeat
	set ol to my fileList(sh)
	if ol is not missing value then
		tell application "System Events"
			try
				if (count of rows of ol) > 0 then
					set r to row 1 of ol
					set out to out & my urlsOf(r, "row")
					try
						set out to out & my urlsOf(UI element 1 of r, "cell")
					end try
				end if
			end try
		end tell
	end if
	set out to out & my urlsOf(sh, "sheet")
	return out
end whereOf

-- How many rows find and scan read in this run, for the caller's timing.
property rowsRead : 0

-- The name of row i (1-based), or "" when it cannot be read.
on nameAt(ol, i)
	set rowsRead to rowsRead + 1
	tell application "System Events" to return my rowName(row i of ol)
end nameAt

-- The names of rows a thru b in one go (one System Events round trip per row and level), or
-- row by row when a row has no text field.
on namesIn(ol, a, b)
	set rowsRead to rowsRead + (b - a + 1)
	tell application "System Events"
		try
			return value of text field 1 of UI element 1 of (rows a thru b of ol)
		end try
	end tell
	set rowsRead to rowsRead - (b - a + 1)
	set out to {}
	repeat with i from a to b
		set end of out to my nameAt(ol, i)
	end repeat
	return out
end namesIn

on sameName(a, b)
	considering case, diacriticals, hyphens, punctuation and white space
		return a is b
	end considering
end sameName

-- Where the wanted names are, reading as few rows as it can. A long list is read at its two
-- ends first (a date sort puts a new file there), then searched by halving in name order
-- (AppleScript's order: case ignored, numbers as numbers, close to the Finder's), with the rows
-- around the end point read too; only a list of at most 120 rows is read whole.
on findIn(sh, wanted)
	set ol to my fileList(sh)
	if ol is missing value then return "list" & tab & "0"
	tell application "System Events" to set n to count of rows of ol
	set out to "count" & tab & n
	if n is 0 then return out
	set found to {}
	set spans to {{1, n}}
	if n > 16 then set spans to {{1, 8}, {n - 7, n}}
	repeat with sp in spans
		set a to item 1 of sp
		set names to my namesIn(ol, a, item 2 of sp)
		repeat with k from 1 to (count of names)
			repeat with w in wanted
				if my sameName(item k of names, contents of w) and (found does not contain (contents of w)) then
					set end of found to contents of w
					set out to out & linefeed & "at" & tab & my clean(contents of w) & tab & (a + k - 1)
				end if
			end repeat
		end repeat
	end repeat
	if (count of found) is (count of wanted) or n ≤ 16 then return out
	if n ≤ 120 then
		set names to my namesIn(ol, 9, n - 8)
		repeat with k from 1 to (count of names)
			repeat with w in wanted
				if my sameName(item k of names, contents of w) and (found does not contain (contents of w)) then
					set end of found to contents of w
					set out to out & linefeed & "at" & tab & my clean(contents of w) & tab & (k + 8)
				end if
			end repeat
		end repeat
		return out
	end if
	set nmFirst to my nameAt(ol, 1)
	set nmLast to my nameAt(ol, n)
	considering numeric strings
		set ascending to (nmFirst ≤ nmLast)
	end considering
	repeat with w in wanted
		set target to contents of w
		if found does not contain target then
			set lo to 1
			set hi to n
			set hit to 0
			repeat while lo ≤ hi and hit is 0
				set mid to (lo + hi) div 2
				set nm to my nameAt(ol, mid)
				if my sameName(nm, target) then
					set hit to mid
				else
					considering numeric strings
						set isLess to (nm < target)
					end considering
					if isLess is ascending then
						set lo to mid + 1
					else
						set hi to mid - 1
					end if
				end if
			end repeat
			if hit is 0 then
				set a to lo - 4
				if a < 1 then set a to 1
				set b to lo + 4
				if b > n then set b to n
				set names to my namesIn(ol, a, b)
				repeat with k from 1 to (count of names)
					if my sameName(item k of names, target) then set hit to a + k - 1
				end repeat
			end if
			if hit > 0 then
				set end of found to target
				set out to out & linefeed & "at" & tab & my clean(target) & tab & hit
			end if
		end if
	end repeat
	return out
end findIn

on findRows(sh, wanted)
	set rowsRead to 0
	set out to my findIn(sh, wanted)
	if out starts with "list" then return out
	return out & linefeed & "reads" & tab & rowsRead
end findRows

-- Rows a thru b (1-based) only, read in one go: the caller reads a long list in parts this way
-- when find could not place a name, and stops at the first part that has it.
on scanRows(sh, args)
	set ol to my fileList(sh)
	if ol is missing value then return "list" & tab & "0"
	tell application "System Events" to set n to count of rows of ol
	set out to "count" & tab & n
	if (count of args) < 3 then return out
	set a to (item 1 of args) as integer
	set b to (item 2 of args) as integer
	set wanted to items 3 thru -1 of args
	if a < 1 then set a to 1
	if b > n then set b to n
	set rowsRead to 0
	if a ≤ b then
		set names to my namesIn(ol, a, b)
		repeat with k from 1 to (count of names)
			repeat with w in wanted
				if my sameName(item k of names, contents of w) then set out to out & linefeed & "at" & tab & my clean(contents of w) & tab & (a + k - 1)
			end repeat
		end repeat
	end if
	return out & linefeed & "reads" & tab & rowsRead
end scanRows

-- The selected rows only (AXSelectedRows), so a long list is not read.
on selectedOf(sh)
	set ol to my fileList(sh)
	if ol is missing value then return "list" & tab & "0"
	set out to "list" & tab & "1"
	set sel to missing value
	tell application "System Events"
		try
			set sel to value of attribute "AXSelectedRows" of ol
		end try
		if sel is missing value then set sel to (rows of ol whose selected is true)
	end tell
	repeat with r in sel
		set out to out & linefeed & "selected" & tab & my clean(my rowName(contents of r))
	end repeat
	return out
end selectedOf

on rowAt(sh, i, wanted)
	set ol to my fileList(sh)
	if ol is missing value then return "list" & tab & "0"
	tell application "System Events"
		if i < 1 or i > (count of rows of ol) then return "changed" & tab & ""
		set r to row i of ol
		set nm to my rowName(r)
		considering case, diacriticals, hyphens, punctuation and white space
			if nm is not wanted then return "changed" & tab & my clean(nm)
		end considering
		try
			perform action "AXScrollToVisible" of r
		end try
		delay 0.3
		set out to "row" & tab & my clean(nm) & tab & my frameOf(r)
		try
			set out to out & linefeed & "view" & tab & my frameOf(value of attribute "AXParent" of ol)
		end try
	end tell
	return out
end rowAt

on buttonOf(sh, which)
	set b to my buttonFor(sh, which)
	if b is missing value then return "button" & tab & "0"
	tell application "System Events"
		set en to "1"
		try
			if (enabled of b) is false then set en to "0"
		end try
		return "button" & tab & "1" & tab & my clean(name of b) & tab & my frameOf(b) & tab & en
	end tell
end buttonOf

on pressOf(sh, which)
	set b to my buttonFor(sh, which)
	if b is missing value then return "pressed" & tab & "0"
	tell application "System Events" to click b
	return "pressed" & tab & "1"
end pressOf

on setName(sh, v)
	set tf to my findRole(sh, "AXTextField", "saveAsNameTextField", 2)
	tell application "System Events"
		if tf is missing value then
			if (count of text fields of sh) is 0 then return "name" & tab & "0"
			set tf to text field 1 of sh
		end if
		try
			set focused of tf to true
		end try
		set value of tf to v
		delay 0.3
		return "name" & tab & "1" & tab & my clean(value of tf)
	end tell
end setName

-- At most 40 elements, three levels down, and never the rows of the file list or the sidebar:
-- a deeper walk did not finish in 40 s.
on describe(sh)
	set out to "describe" & tab & "1"
	set queue to {{sh, 0}}
	set n to 0
	tell application "System Events"
		repeat while (count of queue) > 0 and n < 40
			set {e, d} to item 1 of queue
			set queue to rest of queue
			set n to n + 1
			set r to ""
			set nm to ""
			set v to ""
			set f to ""
			try
				set r to role of e
			end try
			try
				set nm to name of e
			end try
			try
				set v to value of e
			end try
			try
				set f to my frameOf(e)
			end try
			set out to out & linefeed & "el" & tab & d & tab & my clean(r) & tab & my clip(my clean(nm), 60) & tab & my clip(my clean(v), 60) & tab & f
			if d < 3 and r is not in {"AXOutline", "AXTable", "AXList", "AXBrowser"} then
				try
					repeat with k in (UI elements of e)
						set end of queue to {contents of k, d + 1}
					end repeat
				end try
			end if
		end repeat
	end tell
	return out
end describe

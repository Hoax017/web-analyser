use std::collections::HashSet;

use rusqlite::{params, Connection};

use super::requests::{map_summary, SUMMARY_COLUMNS};
use crate::error::AppResult;
use crate::models::{GraphData, GraphNodePosition, NodeGroup, NodePlacement};

pub fn request_node_key(request_id: i64) -> String {
    format!("req:{request_id}")
}

/// Graph = every visible request involved in a link + every request pinned by the user.
/// Links touching a hidden request are dropped.
pub fn get(conn: &Connection, project_id: i64) -> AppResult<GraphData> {
    let visible = super::filters::VISIBLE;
    let mut stmt = conn.prepare(&format!(
        "SELECT {SUMMARY_COLUMNS} FROM requests r
         WHERE r.project_id = ?1 AND {visible} AND (
            r.id IN (SELECT source_request_id FROM links WHERE project_id = ?1)
            OR r.id IN (SELECT target_request_id FROM links WHERE project_id = ?1)
            OR r.id IN (SELECT CAST(substr(node_key, 5) AS INTEGER) FROM graph_nodes
                        WHERE project_id = ?1 AND node_key LIKE 'req:%')
         )
         ORDER BY r.id"
    ))?;
    let requests = stmt
        .query_map([project_id], map_summary)?
        .collect::<Result<Vec<_>, _>>()?;

    let mut stmt =
        conn.prepare("SELECT node_key, x, y FROM graph_nodes WHERE project_id = ?1")?;
    let positions = stmt
        .query_map([project_id], |row| {
            Ok(GraphNodePosition {
                node_key: row.get(0)?,
                x: row.get(1)?,
                y: row.get(2)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let shown: HashSet<i64> = requests.iter().map(|r| r.id).collect();
    let links = super::links::list(conn, project_id)?
        .into_iter()
        .filter(|l| shown.contains(&l.target_request_id) && l.source_request_id.map_or(true, |s| shown.contains(&s)))
        .collect();

    Ok(GraphData {
        requests,
        links,
        positions,
        hidden: hidden_nodes(conn, project_id)?,
    })
}

pub fn hidden_nodes(conn: &Connection, project_id: i64) -> AppResult<Vec<NodeGroup>> {
    let mut stmt = conn.prepare(
        "SELECT method, host, path FROM hidden_nodes WHERE project_id = ?1 ORDER BY host, path, method",
    )?;
    let rows = stmt.query_map([project_id], |row| {
        Ok(NodeGroup {
            method: row.get(0)?,
            host: row.get(1)?,
            path: row.get(2)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn hide(conn: &Connection, project_id: i64, node: &NodeGroup) -> AppResult<()> {
    conn.execute(
        "INSERT OR IGNORE INTO hidden_nodes (project_id, method, host, path) VALUES (?1, ?2, ?3, ?4)",
        params![project_id, node.method, node.host, node.path],
    )?;
    Ok(())
}

pub fn unhide(conn: &Connection, project_id: i64, node: &NodeGroup) -> AppResult<()> {
    conn.execute(
        "DELETE FROM hidden_nodes WHERE project_id = ?1 AND method = ?2 AND host = ?3 AND path = ?4",
        params![project_id, node.method, node.host, node.path],
    )?;
    Ok(())
}

/// Removes a node from the graph: deletes every link touching one of its
/// requests and unpins them. Returns the number of deleted links.
pub fn delete_node(conn: &mut Connection, project_id: i64, node: &NodeGroup) -> AppResult<usize> {
    const MEMBERS: &str =
        "SELECT id FROM requests WHERE project_id = ?1 AND method = ?2 AND host = ?3 AND path = ?4";
    let tx = conn.transaction()?;
    let args = params![project_id, node.method, node.host, node.path];
    let deleted = tx.execute(
        &format!(
            "DELETE FROM links WHERE project_id = ?1
             AND (source_request_id IN ({MEMBERS}) OR target_request_id IN ({MEMBERS}))"
        ),
        args,
    )?;
    tx.execute(
        &format!("DELETE FROM graph_nodes WHERE project_id = ?1 AND node_key IN (SELECT 'req:' || id FROM ({MEMBERS}))"),
        args,
    )?;
    tx.commit()?;
    Ok(deleted)
}

pub fn save_position(conn: &Connection, project_id: i64, node_key: &str, x: f64, y: f64) -> AppResult<()> {
    conn.execute(
        "INSERT INTO graph_nodes (project_id, node_key, x, y) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (project_id, node_key) DO UPDATE SET x = excluded.x, y = excluded.y",
        params![project_id, node_key, x, y],
    )?;
    Ok(())
}

pub fn save_positions(conn: &mut Connection, project_id: i64, placements: &[NodePlacement]) -> AppResult<()> {
    let tx = conn.transaction()?;
    for p in placements {
        save_position(&tx, project_id, &p.node_key, p.x, p.y)?;
    }
    tx.commit()?;
    Ok(())
}

pub fn pin(conn: &Connection, project_id: i64, node_key: &str) -> AppResult<()> {
    conn.execute(
        "INSERT OR IGNORE INTO graph_nodes (project_id, node_key, x, y) VALUES (?1, ?2, NULL, NULL)",
        params![project_id, node_key],
    )?;
    Ok(())
}

pub fn unpin(conn: &Connection, project_id: i64, node_key: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM graph_nodes WHERE project_id = ?1 AND node_key = ?2",
        params![project_id, node_key],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{NewLink, NewProject};

    fn setup() -> (Connection, i64) {
        let mut conn = Connection::open_in_memory().unwrap();
        super::super::migrations::run(&mut conn).unwrap();
        let project = super::super::projects::create(&conn, NewProject { name: "t".into(), start_url: None }).unwrap();
        // 1 and 2: two occurrences of GET /login, 3: GET /me, 4: GET /other.
        for (id, path) in [(1, "/login"), (2, "/login"), (3, "/me"), (4, "/other")] {
            conn.execute(
                "INSERT INTO requests (id, project_id, method, url, host, path, resource_type, started_at,
                    request_headers, response_headers, response_body_encoding)
                 VALUES (?1, ?2, 'GET', 'https://a.org' || ?3, 'a.org', ?3, 'fetch', 0, '[]', '[]', 'none')",
                params![id, project.id, path],
            )
            .unwrap();
        }
        (conn, project.id)
    }

    fn group(path: &str) -> NodeGroup {
        NodeGroup { method: "GET".into(), host: "a.org".into(), path: path.into() }
    }

    #[test]
    fn hides_and_unhides_nodes() {
        let (conn, project) = setup();
        hide(&conn, project, &group("/me")).unwrap();
        hide(&conn, project, &group("/me")).unwrap();
        assert_eq!(get(&conn, project).unwrap().hidden, vec![group("/me")]);
        unhide(&conn, project, &group("/me")).unwrap();
        assert!(get(&conn, project).unwrap().hidden.is_empty());
    }

    #[test]
    fn deleting_a_node_removes_its_links_and_pins() {
        let (mut conn, project) = setup();
        for (source, target) in [(Some(2), 3), (None, 1), (Some(3), 4)] {
            super::super::links::create_manual(
                &conn,
                &NewLink { project_id: project, source_request_id: source, target_request_id: target, variables: vec![] },
            )
            .unwrap();
        }
        pin(&conn, project, &request_node_key(1)).unwrap();
        pin(&conn, project, &request_node_key(4)).unwrap();

        // Both occurrences of /login go: 2 -> 3 and user -> 1.
        assert_eq!(delete_node(&mut conn, project, &group("/login")).unwrap(), 2);
        let graph = get(&conn, project).unwrap();
        assert_eq!(graph.links.len(), 1);
        assert_eq!(graph.positions.iter().map(|p| p.node_key.as_str()).collect::<Vec<_>>(), ["req:4"]);
        assert_eq!(graph.requests.iter().map(|r| r.id).collect::<Vec<_>>(), [3, 4]);
    }
}
